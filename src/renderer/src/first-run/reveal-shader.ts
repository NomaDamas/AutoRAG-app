/**
 * The reveal's choreography solver and the in-window light renderer.
 *
 * `computeRevealState(t)` turns the reveal clock into everything the reveal moves: the ready screen's parts, the
 * light's frame (shared with the desktop windows behind the app, `src/shared/reveal-light.ts`), the "Dazzi" letters
 * and the Finder rising out of the light.
 *
 * `createRevealLightRenderer` draws the light inside the Dazzi window using:
 * - A cached 256×256 value-noise texture (zero per-pixel `sin()` hashing).
 * - Low-resolution fluid field rendering (`<= 320px` on hardware GPUs, `<= 192px` on software rasterizers).
 * - A two-pass FBO composite while `open >= 0.5` so the rising Finder window cutout and 1px glass edge stay crisp
 *   while the fluid swirl stays cheap.
 * - Cached CSS dimensions via `ResizeObserver` so `render()` never triggers forced synchronous layout.
 * - A Canvas 2D fallback with multi-lobe sunflower/sky glow and window cutout when WebGL is unavailable.
 */

import {
	REVEAL_COMPOSITE_FRAGMENT,
	REVEAL_FIELD_FRAGMENT,
	REVEAL_LIGHT_FRAGMENT,
	REVEAL_LIGHT_VERTEX,
	REVEAL_NOISE_SIZE,
	buildRevealNoiseData,
	computeCompositeDimensions,
	computeFieldDimensions,
	computeRevealShaderUniforms,
	isSoftwareWebGlRenderer,
	type RevealLightFrame,
	type RevealLightScene,
	type RevealRenderTier,
} from "../../../shared/reveal-light";
import { REVEAL_T, easeInOut, easeOut, progressIn, revealPhaseAt, spring, type RevealPhase } from "./reveal-timing";

/** The strongest the dusk gets inside the Dazzi window, over the faded ready screen. */
export const WINDOW_DUSK_MAX = 0.96;

export interface GlyphState {
	readonly opacity: number;
	readonly y: number;
	readonly blur: number;
}

export interface RevealState {
	readonly phase: RevealPhase;
	/** The ready screen's own background `[0..1]`. */
	readonly readyBg: number;
	/** Each ready text's fade progress (title, lead, start button) `[0..1]`. */
	readonly textOut: readonly number[];
	readonly logo: {
		/** How far it has glided to the centre `[0..1]`. */
		readonly move: number;
		readonly opacity: number;
		/** Degrees. */
		readonly rotate: number;
	};
	readonly word: { readonly opacity: number; readonly blur: number };
	readonly light: RevealLightFrame;
	readonly finder: {
		readonly visible: boolean;
		readonly y: number;
		readonly scale: number;
		readonly blur: number;
		readonly itemProgress: readonly number[];
	};
	readonly tourTriggered: boolean;
}

const ITEM_COUNT = 4;

/** Every value the reveal draws at clock time `t` (seconds). */
export function computeRevealState(t: number): RevealState {
	const T = REVEAL_T;
	const textOut = [0, 1, 2].map((index) => progressIn(t, [T.textOut[0] + index * 0.06, T.textOut[1] + index * 0.06], easeOut));
	const move = progressIn(t, T.logoMove, easeInOut);
	const markOut = progressIn(t, T.markOut, easeInOut);
	const wordOut = progressIn(t, T.wordOut, easeInOut);
	const open = t >= T.open ? 1 : 0;
	const rise = progressIn(t, T.rise, easeOut);
	const focus = progressIn(t, T.focus, easeOut);
	const dusk = progressIn(t, T.dusk, easeInOut) * (1 - progressIn(t, T.duskOut, easeInOut));
	const light = (0.92 * progressIn(t, T.lightIn, easeInOut) + 0.08 * progressIn(t, T.lightFull, easeInOut)) * (1 - progressIn(t, T.lightOut, easeInOut));
	const glow = progressIn(t, T.glowIn, easeOut) * (1 - progressIn(t, T.glowOut, easeOut));

	return {
		phase: revealPhaseAt(t),
		readyBg: 1 - progressIn(t, T.dusk, easeInOut),
		textOut,
		logo: { move, opacity: 1 - markOut, rotate: T.markTurn * markOut },
		word: { opacity: 1 - wordOut, blur: 8 * wordOut },
		light: {
			time: t,
			dusk,
			light,
			spread: progressIn(t, T.spread, easeInOut),
			glow,
			rise,
			open,
		},
		finder: {
			visible: open === 1,
			y: T.riseOffset * (1 - rise),
			scale: 1 - T.riseScale * (1 - rise),
			blur: T.focusBlur * (1 - focus),
			itemProgress: Array.from({ length: ITEM_COUNT }, (_, index) =>
				progressIn(t, [T.items[0] + index * T.itemStep, T.items[1] + index * T.itemStep], easeOut),
			),
		},
		tourTriggered: t >= T.end,
	};
}

/** Each letter of the word springs up into place, one after another. */
export function computeGlyphStates(word: string, t: number): GlyphState[] {
	return Array.from(word).map((_, index) => {
		const elapsed = t - (REVEAL_T.word + index * REVEAL_T.letterStep);
		const s = spring(elapsed);
		const fade = Math.max(0, Math.min(1, elapsed / 0.35));
		return { opacity: fade, y: 14 * (1 - s), blur: 6 * (1 - fade) };
	});
}

export interface RevealLightRenderer {
	readonly backend: "webgl" | "canvas2d";
	readonly tier: RevealRenderTier;
	render(scene: RevealLightScene, frame: RevealLightFrame): void;
	dispose(): void;
}

interface SizeTracker {
	readonly width: () => number;
	readonly height: () => number;
	dispose(): void;
}

/**
 * Tracks a canvas's CSS size without reading `clientWidth`/`clientHeight` during `requestAnimationFrame`.
 * Reads once on creation, then updates lazily via `ResizeObserver` / `resize`.
 */
function trackCanvasCssSize(canvas: HTMLCanvasElement): SizeTracker {
	let cssWidth = Math.max(1, canvas.clientWidth || window.innerWidth || 1);
	let cssHeight = Math.max(1, canvas.clientHeight || window.innerHeight || 1);

	const onWindowResize = (): void => {
		const w = canvas.clientWidth;
		const h = canvas.clientHeight;
		if (w > 0 && h > 0) {
			cssWidth = w;
			cssHeight = h;
		}
	};

	let observer: ResizeObserver | null = null;
	if (typeof ResizeObserver === "function") {
		observer = new ResizeObserver((entries) => {
			const box = entries[0]?.contentRect;
			if (box !== undefined && box.width > 0 && box.height > 0) {
				cssWidth = Math.round(box.width);
				cssHeight = Math.round(box.height);
			}
		});
		observer.observe(canvas);
	}
	window.addEventListener("resize", onWindowResize);

	return {
		width: () => cssWidth,
		height: () => cssHeight,
		dispose() {
			observer?.disconnect();
			window.removeEventListener("resize", onWindowResize);
		},
	};
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
	const shader = gl.createShader(type);
	if (shader === null) return null;
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		gl.deleteShader(shader);
		return null;
	}
	return shader;
}

function linkProgram(gl: WebGLRenderingContext, vs: WebGLShader, fsSource: string): { program: WebGLProgram; fs: WebGLShader } | null {
	const fs = compile(gl, gl.FRAGMENT_SHADER, fsSource);
	if (fs === null) return null;
	const program = gl.createProgram();
	if (program === null) {
		gl.deleteShader(fs);
		return null;
	}
	gl.attachShader(program, vs);
	gl.attachShader(program, fs);
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		gl.deleteProgram(program);
		gl.deleteShader(fs);
		return null;
	}
	return { program, fs };
}

const FIELD_UNIFORMS = [
	"u_noise",
	"u_res",
	"u_cssSize",
	"u_origin",
	"u_window",
	"u_unit",
	"u_duskMax",
	"u_flares",
	"u_spreadParams",
	"u_riseParams",
	"u_state",
	"u_open",
] as const;

const COMPOSITE_UNIFORMS = [
	"u_field",
	"u_res",
	"u_cssSize",
	"u_origin",
	"u_window",
	"u_unit",
	"u_duskMax",
	"u_riseParams",
	"u_state",
	"u_open",
] as const;

type UniformMap<T extends readonly string[]> = Record<T[number], WebGLUniformLocation | null>;

function lookupUniforms<T extends readonly string[]>(gl: WebGLRenderingContext, program: WebGLProgram, names: T): UniformMap<T> {
	return Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)])) as UniformMap<T>;
}

function detectWebGlContext(canvas: HTMLCanvasElement): { gl: WebGLRenderingContext; tier: RevealRenderTier } | null {
	const baseOpts: WebGLContextAttributes = {
		alpha: true,
		premultipliedAlpha: true,
		antialias: false,
		depth: false,
		stencil: false,
		preserveDrawingBuffer: false,
	};
	let tier: RevealRenderTier = "hardware";
	let gl = canvas.getContext("webgl", { ...baseOpts, failIfMajorPerformanceCaveat: true });
	if (gl === null) {
		gl = canvas.getContext("webgl", baseOpts);
		if (gl === null) return null;
		tier = "software";
	} else {
		try {
			const debugExt = gl.getExtension("WEBGL_debug_renderer_info");
			const renderer = debugExt !== null ? gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
			if (isSoftwareWebGlRenderer(typeof renderer === "string" ? renderer : null)) {
				tier = "software";
			}
		} catch {
			// Keep hardware tier if extension query is restricted.
		}
	}
	return { gl, tier };
}

function createWebGlRenderer(canvas: HTMLCanvasElement): RevealLightRenderer | null {
	const detected = detectWebGlContext(canvas);
	if (detected === null) return null;
	const { gl, tier } = detected;

	const vs = compile(gl, gl.VERTEX_SHADER, REVEAL_LIGHT_VERTEX);
	if (vs === null) return null;

	const single = linkProgram(gl, vs, REVEAL_LIGHT_FRAGMENT);
	if (single === null) {
		gl.deleteShader(vs);
		return null;
	}

	// Optional two-pass FBO programs for crisp window cutout during `open >= 0.5`.
	const fieldPass = linkProgram(gl, vs, REVEAL_FIELD_FRAGMENT);
	const compositePass = fieldPass !== null ? linkProgram(gl, vs, REVEAL_COMPOSITE_FRAGMENT) : null;

	const buffer = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

	// Cached 256×256 value-noise texture on unit 0.
	const noiseTex = gl.createTexture();
	gl.activeTexture(gl.TEXTURE0);
	gl.bindTexture(gl.TEXTURE_2D, noiseTex);
	gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, REVEAL_NOISE_SIZE, REVEAL_NOISE_SIZE, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, buildRevealNoiseData());
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

	const singleLoc = lookupUniforms(gl, single.program, FIELD_UNIFORMS);
	const singlePos = gl.getAttribLocation(single.program, "a_pos");

	const fieldLoc = fieldPass !== null ? lookupUniforms(gl, fieldPass.program, FIELD_UNIFORMS) : null;
	const fieldPos = fieldPass !== null ? gl.getAttribLocation(fieldPass.program, "a_pos") : -1;
	const compLoc = compositePass !== null ? lookupUniforms(gl, compositePass.program, COMPOSITE_UNIFORMS) : null;
	const compPos = compositePass !== null ? gl.getAttribLocation(compositePass.program, "a_pos") : -1;

	// Lazy FBO resources (created on first `open >= 0.5` frame so StageLight never allocates an FBO).
	let fbo: WebGLFramebuffer | null = null;
	let fboTex: WebGLTexture | null = null;
	let fboWidth = 0;
	let fboHeight = 0;
	let fboFailed = fieldPass === null || compositePass === null;

	const ensureFbo = (w: number, h: number): boolean => {
		if (fboFailed) return false;
		if (fbo !== null && fboTex !== null && fboWidth === w && fboHeight === h) return true;
		if (fbo === null) fbo = gl.createFramebuffer();
		if (fboTex === null) fboTex = gl.createTexture();
		if (fbo === null || fboTex === null) {
			fboFailed = true;
			return false;
		}
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, fboTex);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
		const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		if (!ok) {
			fboFailed = true;
			return false;
		}
		fboWidth = w;
		fboHeight = h;
		return true;
	};

	const setFieldUniforms = (
		loc: UniformMap<typeof FIELD_UNIFORMS>,
		bufW: number,
		bufH: number,
		cssW: number,
		cssH: number,
		scene: RevealLightScene,
		frame: RevealLightFrame,
	): void => {
		const u = computeRevealShaderUniforms(frame);
		gl.uniform1i(loc.u_noise, 0);
		gl.uniform2f(loc.u_res, bufW, bufH);
		gl.uniform2f(loc.u_cssSize, cssW, cssH);
		gl.uniform2f(loc.u_origin, scene.originX, scene.originY);
		gl.uniform4f(loc.u_window, scene.windowX, scene.windowY, scene.windowWidth, scene.windowHeight);
		gl.uniform1f(loc.u_unit, scene.unit);
		gl.uniform1f(loc.u_duskMax, scene.duskMax);
		gl.uniform4f(loc.u_flares, u.s1x, u.s1y, u.s2x, u.s2y);
		gl.uniform4f(loc.u_spreadParams, u.reachOuter, u.reachInner, u.spreadFull, u.t);
		gl.uniform4f(loc.u_riseParams, u.ws, u.wcYCss, u.partStrength, u.glass);
		gl.uniform4f(loc.u_state, frame.dusk, frame.light, frame.glow, u.edgeFade);
		gl.uniform1f(loc.u_open, frame.open);
	};

	const size = trackCanvasCssSize(canvas);
	let lastCanvasW = 0;
	let lastCanvasH = 0;

	const resizeCanvas = (w: number, h: number): void => {
		if (lastCanvasW !== w || lastCanvasH !== h) {
			lastCanvasW = w;
			lastCanvasH = h;
			if (canvas.width !== w || canvas.height !== h) {
				canvas.width = w;
				canvas.height = h;
			}
		}
	};

	const bindQuad = (attrib: number): void => {
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.enableVertexAttribArray(attrib);
		gl.vertexAttribPointer(attrib, 2, gl.FLOAT, false, 0, 0);
	};

	return {
		backend: "webgl",
		tier,
		render(scene, frame) {
			const cssW = size.width();
			const cssH = size.height();
			const fieldDim = computeFieldDimensions(cssW, cssH, tier);

			// Fast early-out for pure dusk / idle frames (entire Act 1 `0.00–1.15s`): zero fragment shader work.
			if (frame.light <= 0.001 && frame.open < 0.5) {
				resizeCanvas(fieldDim.width, fieldDim.height);
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.viewport(0, 0, fieldDim.width, fieldDim.height);
				const duskA = frame.dusk * scene.duskMax;
				gl.clearColor(0.024 * duskA, 0.027 * duskA, 0.05 * duskA, duskA);
				gl.clear(gl.COLOR_BUFFER_BIT);
				return;
			}

			// Act 3–4 (`open >= 0.5`): two-pass FBO keeps fluid field low-res and window cutout + 1px edge crisp.
			if (frame.open >= 0.5 && fieldPass !== null && compositePass !== null && fieldLoc !== null && compLoc !== null && ensureFbo(fieldDim.width, fieldDim.height)) {
				// Pass 1: low-res fluid field -> FBO texture.
				gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
				gl.viewport(0, 0, fieldDim.width, fieldDim.height);
				gl.disable(gl.BLEND);
				gl.useProgram(fieldPass.program);
				gl.activeTexture(gl.TEXTURE0);
				gl.bindTexture(gl.TEXTURE_2D, noiseTex);
				bindQuad(fieldPos);
				setFieldUniforms(fieldLoc, fieldDim.width, fieldDim.height, cssW, cssH, scene, frame);
				gl.drawArrays(gl.TRIANGLES, 0, 6);

				// Pass 2: crisp cutout + glass magnification + 1px edge -> canvas.
				const compDim = computeCompositeDimensions(cssW, cssH, tier);
				resizeCanvas(compDim.width, compDim.height);
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.viewport(0, 0, compDim.width, compDim.height);
				gl.useProgram(compositePass.program);
				gl.activeTexture(gl.TEXTURE1);
				gl.bindTexture(gl.TEXTURE_2D, fboTex);
				bindQuad(compPos);
				const u = computeRevealShaderUniforms(frame);
				gl.uniform1i(compLoc.u_field, 1);
				gl.uniform2f(compLoc.u_res, compDim.width, compDim.height);
				gl.uniform2f(compLoc.u_cssSize, cssW, cssH);
				gl.uniform2f(compLoc.u_origin, scene.originX, scene.originY);
				gl.uniform4f(compLoc.u_window, scene.windowX, scene.windowY, scene.windowWidth, scene.windowHeight);
				gl.uniform1f(compLoc.u_unit, scene.unit);
				gl.uniform1f(compLoc.u_duskMax, scene.duskMax);
				gl.uniform4f(compLoc.u_riseParams, u.ws, u.wcYCss, u.partStrength, u.glass);
				gl.uniform4f(compLoc.u_state, frame.dusk, frame.light, frame.glow, u.edgeFade);
				gl.uniform1f(compLoc.u_open, frame.open);
				gl.drawArrays(gl.TRIANGLES, 0, 6);
				return;
			}

			// Single-pass low-res draw for StageLight, Act 2 (`open === 0`), or if FBO is unavailable.
			resizeCanvas(fieldDim.width, fieldDim.height);
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, fieldDim.width, fieldDim.height);
			gl.useProgram(single.program);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, noiseTex);
			bindQuad(singlePos);
			setFieldUniforms(singleLoc, fieldDim.width, fieldDim.height, cssW, cssH, scene, frame);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
		},
		dispose() {
			size.dispose();
			if (fbo !== null) gl.deleteFramebuffer(fbo);
			if (fboTex !== null) gl.deleteTexture(fboTex);
			gl.deleteTexture(noiseTex);
			gl.deleteBuffer(buffer);
			gl.deleteProgram(single.program);
			gl.deleteShader(single.fs);
			if (fieldPass !== null) {
				gl.deleteProgram(fieldPass.program);
				gl.deleteShader(fieldPass.fs);
			}
			if (compositePass !== null) {
				gl.deleteProgram(compositePass.program);
				gl.deleteShader(compositePass.fs);
			}
			gl.deleteShader(vs);
		},
	};
}

function createCanvas2dRenderer(canvas: HTMLCanvasElement): RevealLightRenderer | null {
	const ctx = canvas.getContext("2d");
	if (ctx === null) return null;
	const size = trackCanvasCssSize(canvas);
	let lastW = 0;
	let lastH = 0;

	return {
		backend: "canvas2d",
		tier: "software",
		render(scene, frame) {
			const cssW = size.width();
			const cssH = size.height();
			// Low-res buffer during open===0, modest crisp buffer during window cutout.
			const dim = frame.open >= 0.5 ? computeCompositeDimensions(cssW, cssH, "software") : computeFieldDimensions(cssW, cssH, "software");
			if (lastW !== dim.width || lastH !== dim.height) {
				lastW = dim.width;
				lastH = dim.height;
				if (canvas.width !== dim.width || canvas.height !== dim.height) {
					canvas.width = dim.width;
					canvas.height = dim.height;
				}
			}
			const scaleX = dim.width / cssW;
			const scaleY = dim.height / cssH;
			ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
			ctx.clearRect(0, 0, cssW, cssH);

			const duskA = frame.dusk * scene.duskMax;
			if (duskA > 0.001) {
				ctx.fillStyle = `rgba(6, 7, 13, ${duskA.toFixed(3)})`;
				ctx.fillRect(0, 0, cssW, cssH);
			}

			const cx = scene.windowX - scene.originX + scene.windowWidth / 2;
			const cy = scene.windowY - scene.originY + scene.windowHeight / 2;

			if (frame.light > 0.001) {
				const t = frame.time * 0.7;
				const s = frame.spread * frame.spread * (3 - 2 * frame.spread);
				const unit = scene.unit || cssH;
				const reach = Math.max(cssW, cssH) * (0.12 + 1.2 * s);
				const edgeAlpha = frame.spread > 0.85 ? Math.min(1, (frame.spread - 0.85) / 0.15) : 0;

				// Clip soft clouds to the spreading organic circle when spread < 1 so dusk surrounds it cleanly.
				ctx.save();
				if (edgeAlpha < 0.99) {
					ctx.beginPath();
					ctx.arc(cx, cy, reach, 0, Math.PI * 2);
					ctx.clip();
				}

				// Clean warm cream base so sky-blue pools never mix with dark yellow into olive.
				const base = ctx.createRadialGradient(cx, cy, 0, cx, cy, reach);
				base.addColorStop(0, `rgba(255, 246, 214, ${frame.light.toFixed(3)})`);
				base.addColorStop(0.65, `rgba(255, 238, 184, ${(0.96 * frame.light).toFixed(3)})`);
				base.addColorStop(1, `rgba(255, 238, 184, ${(edgeAlpha * 0.94 * frame.light).toFixed(3)})`);
				ctx.fillStyle = base;
				ctx.fillRect(0, 0, cssW, cssH);

				// Asymmetric drifting sunflower / butter / sky-blue pools matching the WebGL fluid swirl palette.
				const pools: readonly [number, number, number, string, number][] = [
					[cx - unit * 0.34 + Math.sin(t * 0.23) * unit * 0.14, cy - unit * 0.2 + Math.cos(t * 0.19) * unit * 0.12, unit * 0.72, "255, 216, 118", 0.75],
					[cx + unit * 0.4 + Math.cos(t * 0.17) * unit * 0.14, cy + unit * 0.24 + Math.sin(t * 0.21) * unit * 0.12, unit * 0.76, "255, 186, 44", 0.8],
					[cx + unit * 0.16 + Math.sin(t * 0.19 + 1.3) * unit * 0.12, cy - unit * 0.34 + Math.cos(t * 0.16) * unit * 0.1, unit * 0.62, "134, 196, 255", 0.78],
					[cx - unit * 0.28 + Math.cos(t * 0.15 + 1.0) * unit * 0.16, cy + unit * 0.28 + Math.sin(t * 0.18 + 1.0) * unit * 0.14, unit * 0.68, "102, 170, 255", 0.85],
				];
				for (const [bx, by, br, rgb, alpha] of pools) {
					const grad = ctx.createRadialGradient(bx, by, 0, bx, by, br);
					grad.addColorStop(0, `rgba(${rgb}, ${(alpha * frame.light).toFixed(3)})`);
					grad.addColorStop(0.55, `rgba(${rgb}, ${(alpha * 0.45 * frame.light).toFixed(3)})`);
					grad.addColorStop(1, `rgba(${rgb}, 0)`);
					ctx.fillStyle = grad;
					ctx.fillRect(0, 0, cssW, cssH);
				}

				// Two drifting white sheen flares.
				const f1x = cx + 0.32 * Math.sin(t * 0.21) * 1.6 * unit;
				const f1y = cy - 0.18 * Math.cos(t * 0.17) * unit;
				const f2x = cx + 0.45 * Math.cos(t * 0.13 + 2.0) * 1.6 * unit;
				const f2y = cy - 0.25 * Math.sin(t * 0.19 + 1.0) * unit;
				for (const [fx, fy, fr, fa] of [
					[f1x, f1y, unit * 0.44, 0.55],
					[f2x, f2y, unit * 0.36, 0.42],
				] as const) {
					const flare = ctx.createRadialGradient(fx, fy, 0, fx, fy, fr);
					flare.addColorStop(0, `rgba(255, 255, 255, ${(fa * frame.light).toFixed(3)})`);
					flare.addColorStop(1, "rgba(255, 255, 255, 0)");
					ctx.fillStyle = flare;
					ctx.fillRect(0, 0, cssW, cssH);
				}

				if (frame.glow > 0.001) {
					const glowR = Math.min(cssW, cssH) * 0.32;
					const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowR);
					glow.addColorStop(0, `rgba(255, 252, 240, ${(0.95 * frame.glow).toFixed(3)})`);
					glow.addColorStop(0.4, `rgba(255, 219, 115, ${(0.45 * frame.glow).toFixed(3)})`);
					glow.addColorStop(1, "rgba(255, 219, 115, 0)");
					ctx.fillStyle = glow;
					ctx.fillRect(0, 0, cssW, cssH);
				}

				ctx.restore();
			}

			if (frame.open >= 0.5) {
				// The window's outline, cut crisply out of the light, leaving a fading frosted glass veil and a crisp white edge.
				const scale = 1 - REVEAL_T.riseScale * (1 - frame.rise);
				const ww = scene.windowWidth * scale;
				const wh = scene.windowHeight * scale;
				const x = cx - ww / 2;
				const y = cy - wh / 2 + REVEAL_T.riseOffset * (1 - frame.rise);
				ctx.save();
				ctx.globalCompositeOperation = "destination-out";
				ctx.fillStyle = "#000";
				ctx.beginPath();
				ctx.roundRect(x, y, ww, wh, 12 * scale);
				ctx.fill();
				ctx.restore();

				const glassPhase = Math.max(0, 1 - Math.max(0, (frame.rise - 0.55) / 0.45));
				const glassAlpha = 0.32 * glassPhase * frame.light;
				if (glassAlpha > 0.01) {
					ctx.save();
					ctx.fillStyle = `rgba(248, 251, 255, ${glassAlpha.toFixed(3)})`;
					ctx.beginPath();
					ctx.roundRect(x, y, ww, wh, 12 * scale);
					ctx.fill();
					ctx.restore();
				}

				const edgeAlpha = Math.max(0, 1 - Math.max(0, (frame.rise - 0.6) / 0.4)) * frame.light * 0.85;
				if (edgeAlpha > 0.01) {
					ctx.save();
					ctx.strokeStyle = `rgba(255, 255, 255, ${edgeAlpha.toFixed(3)})`;
					ctx.lineWidth = 1.5;
					ctx.beginPath();
					ctx.roundRect(x, y, ww, wh, 12 * scale);
					ctx.stroke();
					ctx.restore();
				}
			}
		},
		dispose() {
			size.dispose();
			ctx.clearRect(0, 0, canvas.width, canvas.height);
		},
	};
}

/** The light inside the Dazzi window: WebGL when it can, a multi-lobe Canvas 2D renderer otherwise. */
export function createRevealLightRenderer(canvas: HTMLCanvasElement): RevealLightRenderer | null {
	try {
		return createWebGlRenderer(canvas) ?? createCanvas2dRenderer(canvas);
	} catch {
		return createCanvas2dRenderer(canvas);
	}
}
