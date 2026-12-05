import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder, ROOT } from "./launch-finder.mjs";

const EVIDENCE = process.env.QA_OUT ?? join(ROOT, ".omo/evidence/bivia-provider");
mkdirSync(EVIDENCE, { recursive: true });

const failures = [];
const check = (name, ok, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
	if (!ok) failures.push(name);
};

const WORK = mkdtempSync(join(tmpdir(), "autorag-qa-bivia-"));
const AGENT_DIR = join(WORK, "pi-agent");
const AUTORAG_HOME = join(WORK, "autorag-home");
const CONFIG = join(WORK, "config.json");
const DOCS = join(WORK, "docs");
mkdirSync(DOCS, { recursive: true });
mkdirSync(AGENT_DIR, { recursive: true });
mkdirSync(join(WORK, "workspace"), { recursive: true });
mkdirSync(AUTORAG_HOME, { recursive: true });
writeFileSync(join(DOCS, "sample.txt"), "Bivia QA sample document.\n");

const readConfig = () => JSON.parse(readFileSync(CONFIG, "utf8"));
writeFileSync(
	CONFIG,
	`${JSON.stringify(
		{
			searchPaths: [DOCS],
			workspacePath: join(WORK, "workspace"),
			memoryPath: join(WORK, "memory.json"),
			jikji: false,
			jev: { backend: "sllm" },
			webSearch: { enabled: false },
		},
		null,
		2,
	)}\n`,
);

const env = {
	AUTORAG_HOME,
	AUTORAG_CONFIG: CONFIG,
	PI_CODING_AGENT_DIR: AGENT_DIR,
	AUTORAG_SKIP_DUPEY_CHECK: "1",
	ELECTRON_RENDERER_URL: "",
	BIVIA_API_KEY: "",
	A8_API_KEY: "",
	OPENROUTER_API_KEY: "",
	OPENAI_API_KEY: "",
	ANTHROPIC_API_KEY: "",
	TYPESAFE_API_KEY: "",
};

const app = await launchFinder({ userDataDir: join(WORK, "user-data"), env });
let page = null;
try {
	page = await finderWindow(app, 30_000);
	page.setDefaultTimeout(30_000);
	const pageErrors = [];
	page.on("pageerror", (error) => pageErrors.push(String(error)));
	await page.waitForSelector(".sidebar__item");

	await page.locator(".sidebar__item--settings").click();
	await page.waitForSelector(".settings-panel");
	await page.locator(".settings-nav-item", { hasText: /AI Models|AI 모델/u }).first().click();
	await page.waitForSelector('.settings-trigger[data-role="jev"]');

	const beforeList = await page.evaluate(() => window.autorag.settings.providersList());
	const beforeBivia = beforeList.find((p) => p.id === "bivia");
	check(
		"providersList exposes Bivia before connect",
		Boolean(beforeBivia) &&
			beforeBivia.name === "Bivia" &&
			beforeBivia.authConfigured === false &&
			beforeBivia.apiKeyEnv === "BIVIA_API_KEY" &&
			beforeBivia.baseUrl === "https://api.articul8.ai/bivia/v1",
		JSON.stringify(beforeBivia),
	);

	await page.locator("button.ai-service-add").click();
	const biviaMenuItem = page
		.locator("button.settings-menu-item", { has: page.locator("span", { hasText: /^Bivia$/u }) })
		.first();
	await biviaMenuItem.waitFor({ state: "visible", timeout: 10_000 });
	await page.screenshot({ path: join(EVIDENCE, "01-connect-menu.png") });
	check("Bivia appears in Connect Service menu", await biviaMenuItem.isVisible());

	await biviaMenuItem.click();
	const modalInput = page.locator(".settings-modal input[type='password'], .settings-modal input[type='text']").first();
	await modalInput.waitFor({ state: "visible", timeout: 10_000 });
	await page.screenshot({ path: join(EVIDENCE, "02-bivia-login-modal.png") });
	check("Bivia API-key login modal opens", await modalInput.isVisible());

	await modalInput.fill("bivia-qa-secret-123");
	await page.locator(".settings-modal button.settings-btn-primary").first().click();

	const biviaRow = page
		.locator(".ai-service-row", { has: page.locator(".ai-service-name", { hasText: /^Bivia$/u }) })
		.first();
	await biviaRow.waitFor({ state: "visible", timeout: 10_000 });
	await page.waitForTimeout(500);
	await page.screenshot({ path: join(EVIDENCE, "03-bivia-connected.png") });
	check("Bivia appears in Connected Services after API-key login", await biviaRow.isVisible());

	const afterConnectList = await page.evaluate(() => window.autorag.settings.providersList());
	const afterBivia = afterConnectList.find((p) => p.id === "bivia");
	check(
		"providersList marks Bivia connected (stored)",
		afterBivia?.authConfigured === true && afterBivia?.authSource === "stored",
		JSON.stringify({ authConfigured: afterBivia?.authConfigured, authSource: afterBivia?.authSource }),
	);

	const authJson = JSON.parse(readFileSync(join(AGENT_DIR, "auth.json"), "utf8"));
	check("auth.json persisted Bivia credential", Boolean(authJson?.bivia), Object.keys(authJson ?? {}).join(","));

	const catalog = await page.evaluate(() => window.autorag.settings.modelsCatalog());
	const catalogBivia = catalog.providers.find((p) => p.id === "bivia");
	check(
		"modelsCatalog includes connected Bivia with BIVIA_API_KEY",
		catalog.error === null && catalogBivia?.authConfigured === true && catalogBivia?.apiKeyEnv === "BIVIA_API_KEY",
		JSON.stringify(catalogBivia),
	);

	await biviaRow.locator("button.ai-service-more").click();
	const testBtn = page.locator("button.settings-menu-item", { hasText: /Test Connection|연결 확인/iu }).first();
	await testBtn.waitFor({ state: "visible", timeout: 5_000 });
	await testBtn.click();
	const note = page.locator(".settings-note").first();
	await note.waitFor({ state: "visible", timeout: 10_000 });
	await page.waitForFunction(
		() => {
			const el = document.querySelector(".settings-note");
			return Boolean(
				el?.textContent &&
					/Bivia:/u.test(el.textContent) &&
					!/checking|Testing|확인 중|테스트 중/iu.test(el.textContent),
			);
		},
		{ timeout: 10_000 },
	);
	const testNotice = (await note.innerText()).trim();
	check("Test connection succeeds for Bivia", /Bivia:/u.test(testNotice) && !/fail|실패/iu.test(testNotice), testNotice);

	const jevTrigger = page.locator('.settings-trigger[data-role="jev"]');
	await jevTrigger.click();
	const biviaPickerProvider = page
		.locator("button.settings-menu-item", { hasText: /Bivia/u })
		.first();
	await biviaPickerProvider.waitFor({ state: "visible", timeout: 10_000 });
	await biviaPickerProvider.click();
	const biviaSubmenu = page.locator('[data-provider-submenu="bivia"]');
	await biviaSubmenu.waitFor({ state: "visible", timeout: 10_000 });
	const biviaModelBtn = biviaSubmenu.locator("button", { hasText: /Bivia \(dec-1\)|dec-1/u }).first();
	await biviaModelBtn.waitFor({ state: "visible", timeout: 10_000 });
	await page.screenshot({ path: join(EVIDENCE, "04-jev-picker-bivia.png") });
	check("Decision model picker lists Bivia (dec-1)", await biviaModelBtn.isVisible());

	await biviaModelBtn.click();
	await page.waitForFunction(
		() => {
			const trigger = document.querySelector('.settings-trigger[data-role="jev"]');
			return Boolean(trigger?.textContent?.includes("dec-1"));
		},
		{ timeout: 10_000 },
	);
	await page.waitForTimeout(400);
	await page.screenshot({ path: join(EVIDENCE, "05-bivia-selected-jev.png") });

	const configAfterPick = readConfig();
	check(
		"config.json saved jev.backend='bivia' and jev.model='dec-1'",
		configAfterPick?.jev?.backend === "bivia" && configAfterPick?.jev?.model === "dec-1",
		JSON.stringify(configAfterPick?.jev),
	);

	const snapshotAfterPick = await page.evaluate(() => window.autorag.settings.configGet());
	check("librarian accepts Bivia jev config without error", snapshotAfterPick.error === null, String(snapshotAfterPick.error));

	const jevBroken = await jevTrigger.evaluate((el) => el.classList.contains("is-broken"));
	check("Decision model trigger is not marked broken", !jevBroken);

	await biviaRow.locator("button.ai-service-more").click();
	const disconnectBtn = page.locator("button.settings-menu-item", { hasText: /Disconnect|연결 해제/u }).first();
	await disconnectBtn.waitFor({ state: "visible", timeout: 5_000 });
	await disconnectBtn.click();
	const confirmDisconnect = page.locator(".settings-alert button.is-danger-solid").first();
	await confirmDisconnect.waitFor({ state: "visible", timeout: 5_000 });
	await confirmDisconnect.click();

	await biviaRow.waitFor({ state: "detached", timeout: 10_000 });
	await page.waitForTimeout(500);
	await page.screenshot({ path: join(EVIDENCE, "06-bivia-disconnected.png") });

	const afterDisconnectList = await page.evaluate(() => window.autorag.settings.providersList());
	const afterDisconnectBivia = afterDisconnectList.find((p) => p.id === "bivia");
	check("Bivia disconnected in providersList", afterDisconnectBivia?.authConfigured === false);

	const configAfterDisconnect = readConfig();
	check(
		"disconnecting Bivia cleaned up jev.backend='bivia' from config.json",
		configAfterDisconnect?.jev?.backend !== "bivia",
		JSON.stringify(configAfterDisconnect?.jev),
	);

	check("no renderer page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
} catch (error) {
	check("run completed", false, String(error).slice(0, 500));
	if (page !== null) {
		await page.screenshot({ path: join(EVIDENCE, "failure.png") }).catch(() => undefined);
	}
} finally {
	await app.close().catch(() => undefined);
	rmSync(WORK, { recursive: true, force: true });
}

if (failures.length > 0) {
	console.log(`\n${failures.length} check(s) failed`);
	process.exit(1);
}
console.log("\nall Bivia manual QA checks passed");
