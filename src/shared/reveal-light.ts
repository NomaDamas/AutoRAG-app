/**
 * The Ready → Finder reveal's light, shared by the two places that draw it:
 * the Dazzi window (the renderer's reveal canvas) and the borderless desktop windows that cover every display
 * behind it (`src/main/reveal-backdrop.ts`). Both run the same fluid field in screen coordinates and follow the
 * same reveal clock, so the light continues across the window's edge without a seam.
 *
 * Performance design (60+ FPS even on software-rendered / low-spec Windows VMs):
 * - Smooth value noise is sampled from a cached 256×256 LUMINANCE texture (`gl.LINEAR`, `gl.REPEAT`) instead of
 *   evaluating 72 per-pixel `sin()` hashes.
 * - Per-frame constants (flare centres, spread radii, glass/edge fades) are computed once on the CPU.
 * - The low-frequency fluid swirl runs at a small resolution (`<= 320px` on hardware GPUs, `<= 192px` on software
 *   rasterizers like SwiftShader/WARP), while the rising Finder window cutout and 1px glass edge run in a cheap
 *   second composite pass (`REVEAL_COMPOSITE_FRAGMENT`) only while `open >= 0.5`.
 * - Pure dusk frames (`light <= 0.001 && open < 0.5`) clear directly without invoking the fluid shader.
 * - The desktop backdrop page drives its own `requestAnimationFrame` clock from a single sync call and includes a
 *   Canvas 2D fallback when WebGL is unavailable.
 */

/** Values the renderer computes each frame from the reveal clock (see `computeRevealState`). */
export interface RevealLightFrame {
	/** Seconds on the reveal clock; drives the flow of the field. */
	readonly time: number;
	/** Dusk layer strength `[0..1]`, scaled by each surface's own maximum. */
	readonly dusk: number;
	/** The light's overall strength `[0..1]`. */
	readonly light: number;
	/** How far the light has spread from the mark `[0..1]` (1 covers the whole desktop). */
	readonly spread: number;
	/** The warm glow behind the mark `[0..1]`. */
	readonly glow: number;
	/** The Finder window's rise `[0..1]`: it starts 22 px low at 95.5 % and settles in place. */
	readonly rise: number;
	/** `1` once the window's outline has opened in the light (`0` before). */
	readonly open: number;
}

export const REVEAL_LIGHT_IDLE: RevealLightFrame = { time: 0, dusk: 0, light: 0, spread: 0, glow: 0, rise: 0, open: 0 };

/** Where a surface sits on screen and where the Dazzi window is, all in CSS pixels in screen space. */
export interface RevealLightScene {
	/** Top-left of this surface on screen. */
	readonly originX: number;
	readonly originY: number;
	/** The Dazzi window's content box on screen. */
	readonly windowX: number;
	readonly windowY: number;
	readonly windowWidth: number;
	readonly windowHeight: number;
	/** Length of one field unit: the height of the display the Dazzi window is on. */
	readonly unit: number;
	/** The strongest the dusk gets on this surface: the window draws it opaque, the desktop leaves a hint of itself. */
	readonly duskMax: number;
}

export type RevealRenderTier = "hardware" | "software";

export interface RevealBufferSize {
	readonly width: number;
	readonly height: number;
	/** Effective buffer pixels per CSS pixel along the longest axis. */
	readonly dpr: number;
}

export interface RevealShaderUniforms {
	readonly t: number;
	readonly s1x: number;
	readonly s1y: number;
	readonly s2x: number;
	readonly s2y: number;
	readonly reachOuter: number;
	readonly reachInner: number;
	readonly spreadFull: number;
	readonly ws: number;
	readonly wcYCss: number;
	readonly partStrength: number;
	readonly glass: number;
	readonly edgeFade: number;
}

/** Side length (power of two) of the cached tileable value-noise texture. */
export const REVEAL_NOISE_SIZE = 256;

const FIELD_MAX_DIM: Readonly<Record<RevealRenderTier, number>> = {
	hardware: 320,
	software: 192,
};

const COMPOSITE_MAX_DIM: Readonly<Record<RevealRenderTier, number>> = {
	hardware: Number.POSITIVE_INFINITY,
	software: 768,
};

const SOFTWARE_RENDERER_PATTERN = /swiftshader|llvmpipe|softpipe|software|microsoft basic render|warp|lavapipe|subzero|vmware|virtualbox|vbox|paravirtual|virtio|parallels|qemu|bochs|cirrus|qxl/i;

/** True when a WebGL renderer string indicates a CPU software rasterizer or low-spec VM virtual GPU. */
export function isSoftwareWebGlRenderer(renderer: string | null | undefined): boolean {
	if (typeof renderer !== "string" || renderer.length === 0) return false;
	return SOFTWARE_RENDERER_PATTERN.test(renderer);
}

let cachedNoiseData: Uint8Array | null = null;

/**
 * Deterministic 256×256 value-noise table matching the shader's original hash distribution.
 * Uploaded once as a `gl.LINEAR` + `gl.REPEAT` `LUMINANCE` texture (64 KB, L2-cache resident).
 */
export function buildRevealNoiseData(): Uint8Array {
	if (cachedNoiseData !== null) return cachedNoiseData;
	const size = REVEAL_NOISE_SIZE;
	const data = new Uint8Array(size * size);
	for (let y = 0; y < size; y += 1) {
		const row = y * size;
		const yTerm = y * 311.7;
		for (let x = 0; x < size; x += 1) {
			const s = Math.sin(x * 127.1 + yTerm) * 43758.5453;
			const frac = s - Math.floor(s);
			data[row + x] = Math.min(255, Math.floor(frac * 256));
		}
	}
	cachedNoiseData = data;
	return data;
}

/** Low-resolution drawing buffer for the smooth fluid light field (max ~5 cycles/screen height). */
export function computeFieldDimensions(cssWidth: number, cssHeight: number, tier: RevealRenderTier): RevealBufferSize {
	const w = Math.max(1, cssWidth);
	const h = Math.max(1, cssHeight);
	const maxDim = FIELD_MAX_DIM[tier];
	const longest = Math.max(w, h);
	const scale = Math.min(1, maxDim / longest);
	const width = Math.max(1, Math.round(w * scale));
	const height = Math.max(1, Math.round(h * scale));
	return { width, height, dpr: width / w };
}

/** Drawing buffer for the crisp window-cutout composite pass while `open >= 0.5`. */
export function computeCompositeDimensions(cssWidth: number, cssHeight: number, tier: RevealRenderTier): RevealBufferSize {
	const w = Math.max(1, cssWidth);
	const h = Math.max(1, cssHeight);
	const maxDim = COMPOSITE_MAX_DIM[tier];
	const longest = Math.max(w, h);
	const scale = Number.isFinite(maxDim) ? Math.min(0.65, maxDim / longest) : 1;
	const width = Math.max(1, Math.round(w * scale));
	const height = Math.max(1, Math.round(h * scale));
	return { width, height, dpr: width / w };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
	return t * t * (3 - 2 * t);
}

/** Precomputes frame-constant trig and easing values once on CPU so fragments do not repeat them. */
export function computeRevealShaderUniforms(frame: RevealLightFrame): RevealShaderUniforms {
	const t = frame.time * 0.7;
	const s1x = 0.32 * Math.sin(t * 0.21) * 1.6;
	const s1y = 0.18 * Math.cos(t * 0.17);
	const s2x = 0.45 * Math.cos(t * 0.13 + 2.0) * 1.6;
	const s2y = 0.25 * Math.sin(t * 0.19 + 1.0);
	const s = frame.spread * frame.spread * (3 - 2 * frame.spread);
	const reach = 0.1 + 1.15 * s;
	const reachOuter = reach * (1 + 0.04 * Math.sin(t * 1.1));
	const reachInner = reach * 0.4;
	const spreadFull = smoothstep(0.85, 1.0, frame.spread);
	const openStep = frame.open >= 0.5 ? 1 : 0;
	const ws = 0.955 + 0.045 * frame.rise;
	const wcYCss = -22.0 * (1 - frame.rise);
	const partStrength = (0.75 / 0.62) * 0.16 * Math.sin(Math.PI * frame.rise) * openStep;
	const glass = 0.5 * (1 - smoothstep(0.55, 1.0, frame.rise));
	const edgeFade = (1 - smoothstep(0.6, 1.0, frame.rise)) * openStep;
	return { t, s1x, s1y, s2x, s2y, reachOuter, reachInner, spreadFull, ws, wcYCss, partStrength, glass, edgeFade };
}

export const REVEAL_LIGHT_VERTEX = `
attribute vec2 a_pos;
void main() {
	gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FIELD_CORE_GLSL = `
uniform sampler2D u_noise;
uniform vec2 u_res;
uniform vec2 u_cssSize;
uniform vec2 u_origin;
uniform vec4 u_window;
uniform float u_unit;
uniform float u_duskMax;
uniform vec4 u_flares;
uniform vec4 u_spreadParams;
uniform vec4 u_riseParams;
uniform vec4 u_state;
uniform float u_open;

float noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return texture2D(u_noise, (i + u + 0.5) * (1.0 / 256.0)).r;
}
float fbm(vec2 p) {
	float v = 0.0, a = 0.5;
	mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
	for (int i = 0; i < 3; i++) {
		v += a * noise(p);
		p = m * p * 2.02 + 0.13;
		a *= 0.5;
	}
	return v;
}
float sdRoundBox(vec2 q, vec2 b, float r) {
	vec2 d = abs(q) - b + r;
	return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}
vec4 evalField(vec2 pc, vec2 p) {
	float t = u_spreadParams.w;
	float rE = length(pc);
	p *= 1.0 + 0.12 * sin(rE * 7.5 - t * 1.6) * exp(-rE * 1.2) + 0.04 * sin(rE * 3.0 - t * 0.7);

	vec2 q = vec2(fbm(p + vec2(0.0, 0.11 * t)), fbm(p + vec2(5.2, 1.3) - vec2(0.09 * t, 0.0)));
	vec2 r = vec2(fbm(p + 1.6 * q + vec2(1.7, 9.2) + 0.15 * t), fbm(p + 1.6 * q + vec2(8.3, 2.8) - 0.12 * t));
	float f = fbm(p + 1.6 * r);

	vec3 cream = vec3(1.00, 0.96, 0.84);
	vec3 butter = vec3(1.00, 0.90, 0.58);
	vec3 sunflower = vec3(1.00, 0.74, 0.16);
	vec3 amber = vec3(1.00, 0.66, 0.22);
	vec3 peach = vec3(1.00, 0.84, 0.66);
	vec3 sky = vec3(0.34, 0.63, 1.00);
	vec3 skyPale = vec3(0.55, 0.78, 1.00);

	float fn = clamp((f - 0.18) * 3.2, 0.0, 1.0);
	float qn = clamp((length(q) - 0.45) * 2.4, 0.0, 1.0);
	vec3 col = mix(cream, butter, smoothstep(0.0, 0.45, fn));
	col = mix(col, sunflower, smoothstep(0.45, 0.9, fn) * 0.8);
	col = mix(col, amber, smoothstep(0.6, 1.0, qn) * 0.42);
	col = mix(col, peach, smoothstep(0.7, 1.0, clamp((r.x - 0.45) * 2.5, 0.0, 1.0)) * 0.35);
	float sn = clamp((fbm(p * 0.9 + 1.4 * r + vec2(3.1, -2.4) - 0.07 * t) - 0.28) * 3.0, 0.0, 1.0);
	float skyW = smoothstep(0.15, 0.7, sn) * (1.0 - smoothstep(0.55, 0.95, fn));
	col = mix(col, mix(skyPale, sky, smoothstep(0.55, 1.0, sn)), skyW * 0.8);

	float band = 1.0 - clamp(abs(f - 0.5) * 2.2, 0.0, 1.0);
	col = mix(col, vec3(1.0), band * band * band * 0.5);
	vec2 d1 = pc - u_flares.xy;
	vec2 d2 = pc - u_flares.zw;
	col = mix(col, vec3(1.0), clamp(0.8 * exp(-dot(d1, d1) * 6.0) + 0.6 * exp(-dot(d2, d2) * 9.0), 0.0, 1.0));
	float rr2 = dot(pc, pc);
	float glow = u_state.z;
	if (glow > 0.001) {
		col = mix(col, vec3(1.0, 0.99, 0.94), clamp(glow * exp(-rr2 * 160.0), 0.0, 1.0));
		col = mix(col, vec3(1.0, 0.86, 0.45), clamp(glow * 0.45 * exp(-rr2 * 18.0), 0.0, 1.0));
	}

	float mask = smoothstep(u_spreadParams.x, u_spreadParams.y, rE + 0.30 * (f - 0.5) + 0.10 * (r.y - 0.5));
	mask = mix(mask, 1.0, u_spreadParams.z);
	return vec4(col, u_state.y * mask);
}
`;

/** Single-pass reveal light shader: used at low-res for StageLight, Act 1–2, and desktop backdrops. */
export const REVEAL_LIGHT_FRAGMENT = `
precision highp float;
${FIELD_CORE_GLSL}
void main() {
	vec2 uv = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) / u_res;
	vec2 screenPos = u_origin + uv * u_cssSize;
	vec2 centre = u_window.xy + u_window.zw * 0.5;
	vec2 pc = (screenPos - centre) / u_unit * vec2(1.0, -1.0);
	vec2 halfWin = u_window.zw * 0.5 / u_unit;

	float ws = u_riseParams.x;
	vec2 wc = vec2(0.0, u_riseParams.y / u_unit);
	float openStep = step(0.5, u_open);
	float wd = openStep > 0.5 ? sdRoundBox(pc - wc, halfWin * ws, (12.0 / u_unit) * ws) : 1.0;
	float inside = openStep > 0.5 ? (1.0 - smoothstep(-0.0012, 0.0012, wd)) : 0.0;

	vec2 p = pc * (0.75 / 0.62);
	if (u_riseParams.z > 0.0001) {
		vec2 outward = length(pc) > 0.0001 ? normalize(pc) : vec2(0.0);
		p += outward * u_riseParams.z * exp(-max(wd, 0.0) * 9.0);
	}
	if (inside > 0.0) {
		p = mix(p, p * 0.74 + vec2(0.0, 0.02), inside);
	}

	vec4 field = evalField(pc, p);
	vec3 col = field.rgb;
	float a = field.a;

	if (openStep > 0.5) {
		col = mix(col, mix(col, vec3(0.97, 0.985, 1.0), 0.35), inside);
		a = mix(a, a * u_riseParams.w, inside);
		float edge = exp(-wd * wd / 0.0000035) * u_state.w;
		col = mix(col, vec3(1.0), clamp(edge, 0.0, 1.0));
		a = max(a, 0.85 * edge * u_state.y);
	}

	float duskA = u_state.x * u_duskMax * (1.0 - inside);
	vec3 duskCol = vec3(0.024, 0.027, 0.05);
	vec3 rgb = col * a + duskCol * duskA * (1.0 - a);
	float outA = a + duskA * (1.0 - a);
	gl_FragColor = vec4(rgb, outA);
}
`;

/** Pass 1 of the two-pass FBO pipeline: computes unpremultiplied fluid field `(col, a)` at low resolution. */
export const REVEAL_FIELD_FRAGMENT = `
precision highp float;
${FIELD_CORE_GLSL}
void main() {
	vec2 uv = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) / u_res;
	vec2 screenPos = u_origin + uv * u_cssSize;
	vec2 centre = u_window.xy + u_window.zw * 0.5;
	vec2 pc = (screenPos - centre) / u_unit * vec2(1.0, -1.0);
	vec2 halfWin = u_window.zw * 0.5 / u_unit;

	vec2 p = pc * (0.75 / 0.62);
	if (u_riseParams.z > 0.0001) {
		float ws = u_riseParams.x;
		vec2 wc = vec2(0.0, u_riseParams.y / u_unit);
		float wd = sdRoundBox(pc - wc, halfWin * ws, (12.0 / u_unit) * ws);
		vec2 outward = length(pc) > 0.0001 ? normalize(pc) : vec2(0.0);
		p += outward * u_riseParams.z * exp(-max(wd, 0.0) * 9.0);
	}

	gl_FragColor = evalField(pc, p);
}
`;

/**
 * Pass 2 of the two-pass FBO pipeline: samples the low-res fluid texture with glass magnification inside the
 * rising Finder window and draws the crisp analytical rounded-box cutout, 1px white edge, and dusk composite.
 */
export const REVEAL_COMPOSITE_FRAGMENT = `
precision highp float;

uniform sampler2D u_field;
uniform vec2 u_res;
uniform vec2 u_cssSize;
uniform vec2 u_origin;
uniform vec4 u_window;
uniform float u_unit;
uniform float u_duskMax;
uniform vec4 u_riseParams;
uniform vec4 u_state;
uniform float u_open;

float sdRoundBox(vec2 q, vec2 b, float r) {
	vec2 d = abs(q) - b + r;
	return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

void main() {
	vec2 fboUv = gl_FragCoord.xy / u_res;
	vec2 topUv = vec2(fboUv.x, 1.0 - fboUv.y);
	vec2 screenPos = u_origin + topUv * u_cssSize;
	vec2 centre = u_window.xy + u_window.zw * 0.5;
	vec2 pc = (screenPos - centre) / u_unit * vec2(1.0, -1.0);
	vec2 halfWin = u_window.zw * 0.5 / u_unit;

	float ws = u_riseParams.x;
	vec2 wc = vec2(0.0, u_riseParams.y / u_unit);
	float openStep = step(0.5, u_open);
	float wd = sdRoundBox(pc - wc, halfWin * ws, (12.0 / u_unit) * ws);
	float inside = (1.0 - smoothstep(-0.0012, 0.0012, wd)) * openStep;

	vec2 centreUv = vec2((centre.x - u_origin.x) / u_cssSize.x, 1.0 - (centre.y - u_origin.y) / u_cssSize.y);
	vec2 glassUv = centreUv + (fboUv - centreUv) * 0.74 + vec2(0.0, (0.02 * (0.62 / 0.75)) * u_unit / u_cssSize.y);
	vec2 sampleUv = clamp(mix(fboUv, glassUv, inside), vec2(0.002), vec2(0.998));

	vec4 field = texture2D(u_field, sampleUv);
	vec3 col = mix(field.rgb, mix(field.rgb, vec3(0.97, 0.985, 1.0), 0.35), inside);
	float a = mix(field.a, field.a * u_riseParams.w, inside);

	float edge = exp(-wd * wd / 0.0000035) * u_state.w;
	col = mix(col, vec3(1.0), clamp(edge, 0.0, 1.0));
	a = max(a, 0.85 * edge * u_state.y);

	float duskA = u_state.x * u_duskMax * (1.0 - inside);
	vec3 duskCol = vec3(0.024, 0.027, 0.05);
	vec3 rgb = col * a + duskCol * duskA * (1.0 - a);
	float outA = a + duskA * (1.0 - a);
	gl_FragColor = vec4(rgb, outA);
}
`;

/**
 * The page each desktop window loads: a full-window low-res canvas running {@link REVEAL_LIGHT_FRAGMENT}
 * (with a Canvas 2D fallback when WebGL is unavailable). Self-contained (no preload, no network).
 *
 * Exposes:
 * - `window.__revealFrame(frame)` for direct frame drawing.
 * - `window.__revealClock(timeSec, speed, playing)` so the desktop window runs its own VSync `rAF` loop in
 *   lockstep with the Dazzi window without per-frame IPC or `executeJavaScript` traffic.
 * - `window.__revealScene(scene)` so a prewarmed window can adopt updated window coordinates before showing.
 */
export function revealBackdropPageHtml(scene: RevealLightScene): string {
	const sceneJson = JSON.stringify(scene);
	return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}canvas{display:block;width:100vw;height:100vh}
</style></head><body><canvas id="c"></canvas><script>
(function(){
var scene=${sceneJson};
var VS=${JSON.stringify(REVEAL_LIGHT_VERTEX)};
var FS=${JSON.stringify(REVEAL_LIGHT_FRAGMENT)};
var SW_RE=${SOFTWARE_RENDERER_PATTERN.toString()};
var c=document.getElementById("c");
var cssW=Math.max(1,innerWidth),cssH=Math.max(1,innerHeight);
addEventListener("resize",function(){cssW=Math.max(1,innerWidth);cssH=Math.max(1,innerHeight);});

function sm(a,b,x){var t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);}
function bez(a,b,c1,d){return function(x){if(x<=0)return 0;if(x>=1)return 1;var lo=0,hi=1,t=x;for(var i=0;i<16;i++){t=(lo+hi)*0.5;var m=1-t;var at=3*m*m*t*a+3*m*t*t*c1+t*t*t;if(at<x)lo=t;else hi=t;}var m2=1-t;return 3*m2*m2*t*b+3*m2*t*t*d+t*t*t;};}
var easeOut=bez(0.16,1,0.3,1),easeInOut=bez(0.45,0,0.2,1);
function prog(t,a,b,e){var p=Math.max(0,Math.min(1,(t-a)/(b-a)));return e?e(p):p;}
function frameAt(t){
var rise=prog(t,3.7,5.0,easeOut);
var dusk=prog(t,0,1.15,easeInOut)*(1-prog(t,4.5,5.5,easeInOut));
var light=(0.92*prog(t,1.15,1.8,easeInOut)+0.08*prog(t,3.2,3.6,easeInOut))*(1-prog(t,4.75,5.5,easeInOut));
var glow=prog(t,1.15,1.95,easeOut)*(1-prog(t,3.55,4.05,easeOut));
var spread=prog(t,1.15,3.2,easeInOut);
return {time:t,dusk:dusk,light:light,spread:spread,glow:glow,rise:rise,open:t>=3.68?1:0};
}

function makeNoise(){
var d=new Uint8Array(65536);
for(var y=0;y<256;y++){var r=y*256,yt=y*311.7;for(var x=0;x<256;x++){var s=Math.sin(x*127.1+yt)*43758.5453;d[r+x]=Math.min(255,Math.floor((s-Math.floor(s))*256));}}
return d;
}

var opts={alpha:true,premultipliedAlpha:true,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:false};
var gl=c.getContext("webgl",Object.assign({failIfMajorPerformanceCaveat:true},opts));
var maxDim=320;
if(!gl){
gl=c.getContext("webgl",opts);
maxDim=192;
}else{
try{
var ext=gl.getExtension("WEBGL_debug_renderer_info");
var ren=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
if(typeof ren==="string"&&SW_RE.test(ren))maxDim=192;
}catch(_){}
}

var drawFrame=function(){};
var hasWebGl=false;
if(gl){
function sh(type,src){var s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);return s;}
var progGl=gl.createProgram();gl.attachShader(progGl,sh(gl.VERTEX_SHADER,VS));gl.attachShader(progGl,sh(gl.FRAGMENT_SHADER,FS));gl.linkProgram(progGl);
if(gl.getProgramParameter(progGl,gl.LINK_STATUS)){
hasWebGl=true;
var buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);
gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
var pos=gl.getAttribLocation(progGl,"a_pos");
var tex=gl.createTexture();gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tex);
gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
gl.texImage2D(gl.TEXTURE_2D,0,gl.LUMINANCE,256,256,0,gl.LUMINANCE,gl.UNSIGNED_BYTE,makeNoise());
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.REPEAT);
var names=["u_noise","u_res","u_cssSize","u_origin","u_window","u_unit","u_duskMax","u_flares","u_spreadParams","u_riseParams","u_state","u_open"];
var loc={};names.forEach(function(n){loc[n]=gl.getUniformLocation(progGl,n);});
gl.useProgram(progGl);
gl.uniform1i(loc.u_noise,0);
gl.enableVertexAttribArray(pos);
gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
var lastW=0,lastH=0;

drawFrame=function(f){
var scale=Math.min(1,maxDim/Math.max(cssW,cssH));
var w=Math.max(1,Math.round(cssW*scale)),h=Math.max(1,Math.round(cssH*scale));
if(lastW!==w||lastH!==h){lastW=w;lastH=h;if(c.width!==w||c.height!==h){c.width=w;c.height=h;}gl.viewport(0,0,w,h);}
if(f.light<=0.001&&f.open<0.5){
var da=f.dusk*scene.duskMax;
gl.clearColor(0.024*da,0.027*da,0.05*da,da);
gl.clear(gl.COLOR_BUFFER_BIT);
return;
}
var t=f.time*0.7;
var s=f.spread*f.spread*(3-2*f.spread);
var reach=0.1+1.15*s;
var openStep=f.open>=0.5?1:0;
gl.useProgram(progGl);
gl.uniform2f(loc.u_res,w,h);
gl.uniform2f(loc.u_cssSize,cssW,cssH);
gl.uniform2f(loc.u_origin,scene.originX,scene.originY);
gl.uniform4f(loc.u_window,scene.windowX,scene.windowY,scene.windowWidth,scene.windowHeight);
gl.uniform1f(loc.u_unit,scene.unit);
gl.uniform1f(loc.u_duskMax,scene.duskMax);
gl.uniform4f(loc.u_flares,0.32*Math.sin(t*0.21)*1.6,0.18*Math.cos(t*0.17),0.45*Math.cos(t*0.13+2)*1.6,0.25*Math.sin(t*0.19+1));
gl.uniform4f(loc.u_spreadParams,reach*(1+0.04*Math.sin(t*1.1)),reach*0.4,sm(0.85,1,f.spread),t);
gl.uniform4f(loc.u_riseParams,0.955+0.045*f.rise,-22*(1-f.rise),(0.75/0.62)*0.16*Math.sin(Math.PI*f.rise)*openStep,0.5*(1-sm(0.55,1,f.rise)));
gl.uniform4f(loc.u_state,f.dusk,f.light,f.glow,(1-sm(0.6,1,f.rise))*openStep);
gl.uniform1f(loc.u_open,f.open);
gl.drawArrays(gl.TRIANGLES,0,6);
};
}
}
if(!hasWebGl){
var ctx=c.getContext("2d");
if(ctx){
drawFrame=function(f){
var scale=Math.min(1,192/Math.max(cssW,cssH));
var w=Math.max(1,Math.round(cssW*scale)),h=Math.max(1,Math.round(cssH*scale));
if(c.width!==w||c.height!==h){c.width=w;c.height=h;}
ctx.setTransform(scale,0,0,scale,0,0);
ctx.clearRect(0,0,cssW,cssH);
var da=f.dusk*scene.duskMax;
if(da>0.001){ctx.fillStyle="rgba(6,7,13,"+da.toFixed(3)+")";ctx.fillRect(0,0,cssW,cssH);}
if(f.light>0.001){
var cx=scene.windowX-scene.originX+scene.windowWidth*0.5;
var cy=scene.windowY-scene.originY+scene.windowHeight*0.5;
var t=f.time*0.7;
var s=f.spread*f.spread*(3-2*f.spread);
var reach=Math.max(cssW,cssH)*(0.12+1.2*s);
var base=ctx.createRadialGradient(cx,cy,0,cx,cy,reach);
base.addColorStop(0,"rgba(255,246,214,"+f.light.toFixed(3)+")");
base.addColorStop(0.55,"rgba(255,232,162,"+(0.96*f.light).toFixed(3)+")");
base.addColorStop(1,"rgba(255,232,162,"+(f.spread>0.85?0.94*f.light:0).toFixed(3)+")");
ctx.fillStyle=base;ctx.fillRect(0,0,cssW,cssH);
var unit=scene.unit||cssH;
var blobs=[
[cx-unit*0.32+Math.sin(t*0.23)*unit*0.14,cy-unit*0.18+Math.cos(t*0.19)*unit*0.12,unit*0.72,"255,204,76",0.72],
[cx+unit*0.38+Math.cos(t*0.17)*unit*0.14,cy+unit*0.24+Math.sin(t*0.21)*unit*0.12,unit*0.75,"255,186,44",0.78],
[cx-unit*0.28+Math.cos(t*0.15+1)*unit*0.16,cy+unit*0.28+Math.sin(t*0.18+1)*unit*0.14,unit*0.66,"112,178,255",0.82],
[cx+unit*0.22+Math.sin(t*0.14+2)*unit*0.15,cy-unit*0.32+Math.cos(t*0.16+2)*unit*0.12,unit*0.62,"134,196,255",0.76]
];
for(var i=0;i<blobs.length;i++){
var b=blobs[i];
var bg=ctx.createRadialGradient(b[0],b[1],0,b[0],b[1],b[2]);
bg.addColorStop(0,"rgba("+b[3]+","+(b[4]*f.light).toFixed(3)+")");
bg.addColorStop(0.6,"rgba("+b[3]+","+(b[4]*0.45*f.light).toFixed(3)+")");
bg.addColorStop(1,"rgba("+b[3]+",0)");
ctx.fillStyle=bg;ctx.fillRect(0,0,cssW,cssH);
}
}
};
}
}

var rafId=0,clockStart=0,clockSpeed=1,running=false;
function stopClock(){running=false;if(rafId){cancelAnimationFrame(rafId);rafId=0;}}
function step(now){
if(!running)return;
var t=((now-clockStart)/1000)*clockSpeed;
if(t>=5.6){drawFrame(frameAt(5.6));stopClock();return;}
drawFrame(frameAt(t));
rafId=requestAnimationFrame(step);
}
window.__revealScene=function(next){if(next)scene=next;};
window.__revealFrame=function(f){stopClock();drawFrame(f);};
window.__revealClock=function(timeSec,speed,play){
clockSpeed=speed||1;
if(!play){stopClock();drawFrame(frameAt(timeSec));return;}
clockStart=performance.now()-(timeSec*1000)/clockSpeed;
if(!running){running=true;drawFrame(frameAt(timeSec));rafId=requestAnimationFrame(step);}
};
drawFrame({time:0,dusk:0,light:0,spread:0,glow:0,rise:0,open:0});
})();
</script></body></html>`;
}

/** Narrows an IPC payload to a {@link RevealLightFrame} with finite numbers. */
export function isRevealLightFrame(value: unknown): value is RevealLightFrame {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return ["time", "dusk", "light", "spread", "glow", "rise", "open"].every((key) => typeof v[key] === "number" && Number.isFinite(v[key]));
}
