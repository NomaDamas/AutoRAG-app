// Live E2E QA for Default File Manager integration (macOS & Windows).
//
// macOS checks (run inside Tart VM via `bun run qa script --vm scripts/manual-qa/run-qa-default-file-manager.mjs`):
//   1. Settings → General renders both "Use as Default File Manager" and
//      "Open Desktop folders and new Finder windows in Dazzi" switches;
//      toggling ON writes `defaults read -g NSFileViewer == com.autorag.app`,
//      registers LaunchServices `public.folder` handler, and starts the Finder
//      window watcher (`interceptRevealActive === true`); toggling OFF restores
//      Finder and stops the watcher.
//   2. The native macOS AppleEvent `misc`/`mvis` reveal hook is loaded in the running
//      Electron main process (`defaultFileManager.status().macRevealHookLoaded === true`).
//   3. Sending a real macOS AppleEvent `misc`/`mvis` (`kAERevealSelection`) to the
//      running Electron process reveals and selects the target file inside Dazzi!
//   4. Opening a folder in real Finder.app (including a folder on ~/Desktop, simulating
//      double-clicking a Desktop folder) is intercepted by the Finder window watcher:
//      the Finder window is closed and Dazzi opens that folder!
//   5. Launching with `--autorag-default-open <folder>` hands over to the running
//      instance and opens that folder in Dazzi.
//   6. Screenshots of Settings → General, revealed file, intercepted Desktop folder,
//      and disabled state are saved to `QA_OUT`.
//
// Windows checks (run on Windows via SSH `bun scripts/manual-qa/run-qa-default-file-manager.mjs`):
//   1. Settings → General renders both "Use as Default File Manager" and
//      "Also intercept 'Show in folder' from other apps" switches.
//   2. Toggling ON writes HKCU `Folder\shell\open\command`, `Directory\shell\open\command`,
//      and Win+E CLSID `{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command`
//      and starts the background Explorer window watcher (`interceptRevealActive === true`).
//   3. Opening a folder via `--autorag-default-open <dir>` hands over to the running app.
//   4. Opening a file with Windows Explorer (`explorer.exe /select,<file>`, simulating
//      Chrome/VS Code `SHOpenFolderAndSelectItems`) is intercepted by the watcher:
//      the Explorer window is closed and Dazzi reveals & selects the target file!
//   5. Toggling OFF removes all HKCU keys and stops the watcher, cleanly restoring Explorer.
//
// Prerequisites: `bun run build`.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { finderWindow, launchFinder } from "./launch-finder.mjs";
import { isMac, isWindows } from "./platform.mjs";

const OUT = process.env.QA_OUT ?? mkdtempSync(join(tmpdir(), "autorag-qa-dfm-out-"));
mkdirSync(OUT, { recursive: true });

const WORK = realpathSync(mkdtempSync(join(tmpdir(), "autorag-qa-dfm-")));
const USER_DATA = join(WORK, "user-data");
const TARGET_DIR = join(WORK, "target-folder");
const REVEAL_DIR = join(WORK, "reveal-folder");
const REVEAL_FILE = join(REVEAL_DIR, "find-me-in-dazzi.txt");
const EXTRA_FILE = join(TARGET_DIR, "opened-via-default-manager.txt");
const DESKTOP_FOLDER = isMac ? join(homedir(), "Desktop", `dazzi-qa-desktop-${Date.now()}`) : null;
const DESKTOP_FILE = DESKTOP_FOLDER ? join(DESKTOP_FOLDER, "opened-from-desktop.txt") : null;
const MAC_DMG_VOL_NAME = `DazziQaDmg${Date.now()}`;
const MAC_DMG_MOUNT = isMac ? `/Volumes/${MAC_DMG_VOL_NAME}` : null;
const MAC_DMG_FILE = isMac ? join(WORK, `${MAC_DMG_VOL_NAME}.dmg`) : null;
const MAC_DMG_MARKER = "inside-dmg-installer.txt";
const MAC_PACKAGE_DIR = isMac ? join(WORK, "SampleDoc.pages") : null;
const MAC_PACKAGE_INNER = MAC_PACKAGE_DIR ? join(MAC_PACKAGE_DIR, "package-inner.txt") : null;
const WIN_ZIP_FILE = isWindows ? join(WORK, "sample-archive.zip") : null;
const WIN_GODMODE_DIR = isWindows ? join(WORK, "GodMode.{ED7BA470-8E54-465E-825C-99712043E01C}") : null;
const WIN_BAT_FILE = isWindows ? join(WORK, "native-exec-test.bat") : null;
const WIN_BAT_PROOF = isWindows ? join(WORK, "native-exec-proof.txt") : null;

for (const dir of [USER_DATA, TARGET_DIR, REVEAL_DIR]) mkdirSync(dir, { recursive: true });
writeFileSync(REVEAL_FILE, "reveal target\n");
writeFileSync(EXTRA_FILE, "folder open target\n");
if (DESKTOP_FOLDER && DESKTOP_FILE) {
	mkdirSync(DESKTOP_FOLDER, { recursive: true });
	writeFileSync(DESKTOP_FILE, "desktop folder intercept target\n");
}
if (isMac && MAC_DMG_FILE && MAC_PACKAGE_DIR && MAC_PACKAGE_INNER) {
	const dmgSrc = join(WORK, "dmg-src");
	mkdirSync(dmgSrc, { recursive: true });
	writeFileSync(join(dmgSrc, MAC_DMG_MARKER), "dmg payload\n");
	execFileSync("/usr/bin/hdiutil", ["create", "-volname", MAC_DMG_VOL_NAME, "-srcfolder", dmgSrc, "-ov", "-format", "UDZO", MAC_DMG_FILE], {
		timeout: 30_000,
	});
	mkdirSync(MAC_PACKAGE_DIR, { recursive: true });
	writeFileSync(MAC_PACKAGE_INNER, "opaque pages package\n");
}
if (isWindows && WIN_ZIP_FILE && WIN_GODMODE_DIR && WIN_BAT_FILE && WIN_BAT_PROOF) {
	const zipSrc = join(WORK, "zip-src");
	mkdirSync(zipSrc, { recursive: true });
	writeFileSync(join(zipSrc, "archived.txt"), "zip payload\n");
	execFileSync(
		"powershell.exe",
		[
			"-NoProfile",
			"-Command",
			`Compress-Archive -Path '${zipSrc.replaceAll("'", "''")}\\*' -DestinationPath '${WIN_ZIP_FILE.replaceAll("'", "''")}' -Force`,
		],
		{ timeout: 15_000, windowsHide: true },
	);
	mkdirSync(WIN_GODMODE_DIR, { recursive: true });
	writeFileSync(WIN_BAT_FILE, `@echo off\r\necho EXECUTED> "${WIN_BAT_PROOF}"\r\n`);
}

let failures = 0;
const check = (name, ok, detail = "") => {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === "" ? "" : ` — ${detail}`}`);
	if (!ok) failures += 1;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (probe, timeoutMs = 20_000) => {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const val = await probe();
		if (val) return val;
		if (Date.now() >= deadline) return false;
		await sleep(150);
	}
};

function readMacNsFileViewer() {
	try {
		return execFileSync("/usr/bin/defaults", ["read", "-g", "NSFileViewer"], { encoding: "utf8" }).trim();
	} catch {
		return "";
	}
}

function readWinReg(key) {
	try {
		return execFileSync("reg.exe", ["query", key, "/ve"], { encoding: "utf8", windowsHide: true });
	} catch {
		return "";
	}
}

let app;
try {
	app = await launchFinder({ userDataDir: USER_DATA });
	const page = await finderWindow(app);

	const initialStatus = await page.evaluate(() => window.autorag.defaultFileManager.status());
	console.log("initial defaultFileManager.status:", JSON.stringify(initialStatus));
	check("bridge status reports supported on this OS", initialStatus.supported === true, initialStatus.platform);

	// Open Settings → General (Default File Manager is now the top section and defaults to ON).
	await page.locator(".sidebar__item--settings").click();
	const dfmSwitch = page.getByRole("switch", { name: /Use as Default File Manager|Always open folders in Dazzi|기본 파일 관리자로 사용|폴더를 Dazzi로 항상 열기/u });
	await dfmSwitch.waitFor({ timeout: 20_000 });
	check("default file manager switch defaults to ON at top of General", (await dfmSwitch.getAttribute("aria-checked")) === "true");

	// Toggle OFF then ON to exercise full live registration in unpackaged QA runs.
	await dfmSwitch.click();
	await until(async () => (await dfmSwitch.getAttribute("aria-checked")) === "false");
	await dfmSwitch.click();
	const enabledStatus = await until(async () => {
		const s = await page.evaluate(() => window.autorag.defaultFileManager.status());
		return s.enabled && s.osRegistered ? s : false;
	});
	check("toggling ON registers OS default file manager", enabledStatus !== false, JSON.stringify(enabledStatus));
	await page.screenshot({ path: join(OUT, "01-settings-enabled.png") });

	if (isMac) {
		check("macOS NSFileViewer set to com.autorag.app", readMacNsFileViewer() === "com.autorag.app", readMacNsFileViewer());
		check("macOS native AppleEvent misc/mvis hook loaded", initialStatus.macRevealHookLoaded === true);

		const macInterceptSwitch = page.getByRole("switch", {
			name: /Open Desktop folders and new Finder windows in Dazzi|Also open new Finder windows in Dazzi|바탕화면 폴더·새 Finder 창도 Dazzi로 열기|새 Finder 창도 Dazzi로 열기/u,
		});
		await macInterceptSwitch.waitFor({ timeout: 10_000 });
		check("macOS Finder window intercept sub-switch is ON by default when enabled", (await macInterceptSwitch.getAttribute("aria-checked")) === "true");
		const macStatus = await page.evaluate(() => window.autorag.defaultFileManager.status());
		check("macOS Finder window watcher is active", macStatus.interceptRevealActive === true, JSON.stringify(macStatus));

		// Send real macOS AppleEvent `misc`/`mvis` (`kAERevealSelection`) to the running Electron PID!
		const mainPid = app.process().pid;
		const sendAeJxa = `
ObjC.import("Cocoa");
ObjC.import("Carbon");
function run(argv) {
	const pid = parseInt(argv[0], 10);
	const filePath = argv[1];
	const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
	const event = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
		0x6d697363, // 'misc' kAEMiscStandards
		0x6d766973, // 'mvis' kAERevealSelection
		target,
		0,
		0
	);
	const url = $.NSURL.fileURLWithPath(filePath);
	const fileDesc = $.NSAppleEventDescriptor.descriptorWithFileURL(url);
	const list = $.NSAppleEventDescriptor.listDescriptor;
	list.insertDescriptorAtIndex(fileDesc, 1);
	event.setParamDescriptorForKeyword(list, 0x2d2d2d2d); // '----' keyDirectObject
	const err = Ref();
	const reply = event.sendEventWithOptionsTimeoutError(2, 5.0, err); // kAENoReply = 2
	return reply ? "sent" : "sent-noreply";
}
`;
		const aeOut = execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", sendAeJxa, String(mainPid), REVEAL_FILE], { encoding: "utf8" }).trim();
		console.log("macOS AppleEvent misc/mvis send result:", aeOut);

		const revealedRow = page.locator(`[data-path="${REVEAL_FILE}"]`).first();
		const revealed = await until(async () => (await revealedRow.count()) > 0, 15_000);
		check("macOS AppleEvent misc/mvis reveals file in Dazzi", revealed !== false, REVEAL_FILE);
		await page.screenshot({ path: join(OUT, "02-mac-revealed-via-appleevent.png") });

		// Real Desktop folder open in Finder.app -> intercepted by mac-finder-watcher, Finder window closed, opened in Dazzi!
		// Give the watcher one tick to finish its initial snapshot before opening the Desktop folder in Finder.
		await sleep(600);
		const openDesktopInFinderJxa = `
const Finder = Application("Finder");
function run(argv) {
	Finder.open(Path(argv[0]));
	return String(Finder.finderWindows().length);
}
`;
		const finderOpenCount = execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", openDesktopInFinderJxa, DESKTOP_FOLDER], {
			encoding: "utf8",
		}).trim();
		console.log("macOS Finder.open(Desktop folder) window count:", finderOpenCount);

		const desktopRow = page.locator(`[data-path="${DESKTOP_FILE}"]`).first();
		const desktopIntercepted = await until(async () => (await desktopRow.count()) > 0, 15_000);
		check("macOS Finder window for Desktop folder intercepted and opened in Dazzi", desktopIntercepted !== false, DESKTOP_FILE);

		const remainingFinderWindows = await until(async () => {
			const count = Number(
				execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", 'const F = Application("Finder"); String(F.finderWindows().length)'], {
					encoding: "utf8",
				}).trim(),
			);
			return count === 0;
		}, 10_000);
		check("macOS intercepted Finder window is closed automatically", remainingFinderWindows === true);
		await page.screenshot({ path: join(OUT, "02b-mac-desktop-folder-intercepted.png") });

		// DMG & mounted disk-image exception QA:
		// 1. Opening a .dmg via `--autorag-default-open` hands off to native macOS (DiskImageMounter) instead of opening in Dazzi.
		const macExecPath = await app.evaluate(() => process.execPath);
		const macAppPath = await app.evaluate(({ app: electronApp }) => electronApp.getAppPath());
		const macIsPackaged = await app.evaluate(({ app: electronApp }) => electronApp.isPackaged);
		const dmgHelperArgs = [
			...(macIsPackaged ? [] : [macAppPath]),
			`--user-data-dir=${USER_DATA}`,
			"--autorag-default-open",
			MAC_DMG_FILE,
		];
		execFileSync(macExecPath, dmgHelperArgs, { timeout: 20_000 });
		const dmgMounted = await until(async () => {
			try {
				const hdi = execFileSync("/usr/bin/hdiutil", ["info", "-plist"], { encoding: "utf8" });
				return hdi.includes(`<string>${MAC_DMG_MOUNT}</string>`);
			} catch {
				return false;
			}
		}, 20_000);
		check("macOS .dmg handed off via --autorag-default-open mounts natively instead of hijacking into Dazzi", dmgMounted === true, MAC_DMG_MOUNT);

		// 2. Opening the mounted DMG volume in Finder stays open in Finder (NOT closed/intercepted by mac-finder-watcher).
		execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", openDesktopInFinderJxa, MAC_DMG_MOUNT], { encoding: "utf8" });
		await sleep(1200);
		const dmgFinderStillOpen = Number(
			execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", 'const F = Application("Finder"); String(F.finderWindows().length)'], {
				encoding: "utf8",
			}).trim(),
		);
		const dmgRowInDazzi = await page.locator(`[data-path="${join(MAC_DMG_MOUNT, MAC_DMG_MARKER)}"]`).count();
		check("macOS mounted DMG Finder window is NOT closed by mac-finder-watcher", dmgFinderStillOpen >= 1, `finderWindows=${dmgFinderStillOpen}`);
		check("macOS mounted DMG contents are NOT hijacked into Dazzi", dmgRowInDazzi === 0, `dmgRowInDazzi=${dmgRowInDazzi}`);

		// 3. Sending AppleEvent misc/mvis for the mounted DMG root (simulating DiskImageMounter -> NSFileViewer) does NOT open it in Dazzi.
		execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", sendAeJxa, String(mainPid), MAC_DMG_MOUNT], { encoding: "utf8" });
		await sleep(800);
		const dmgRowAfterReveal = await page.locator(`[data-path="${join(MAC_DMG_MOUNT, MAC_DMG_MARKER)}"]`).count();
		check("macOS AppleEvent misc/mvis for mounted DMG volume is NOT hijacked into Dazzi", dmgRowAfterReveal === 0);

		// 4. Opening an opaque macOS package (.pages directory) via `--autorag-default-open` does NOT open its internals as a folder in Dazzi.
		execFileSync(macExecPath, [
			...(macIsPackaged ? [] : [macAppPath]),
			`--user-data-dir=${USER_DATA}`,
			"--autorag-default-open",
			MAC_PACKAGE_DIR,
		], { timeout: 20_000 });
		await sleep(800);
		const pkgRowInDazzi = await page.locator(`[data-path="${MAC_PACKAGE_INNER}"]`).count();
		check("macOS package (.pages) is NOT opened as a folder in Dazzi", pkgRowInDazzi === 0);
		await page.screenshot({ path: join(OUT, "02c-mac-dmg-and-package-not-hijacked.png") });
	}

	if (isWindows) {
		const folderReg = readWinReg("HKCU\\Software\\Classes\\Folder\\shell\\open\\command");
		const winEReg = readWinReg("HKCU\\Software\\Classes\\CLSID\\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\\shell\\opennewwindow\\command");
		check("Windows HKCU Folder open command registered", folderReg.includes("--autorag-default-open"), folderReg.trim());
		check("Windows HKCU Win+E CLSID command registered", winEReg.includes("--autorag-new-window"), winEReg.trim());

		const interceptSwitch = page.getByRole("switch", { name: /Also intercept|가로채기/u });
		await interceptSwitch.waitFor({ timeout: 10_000 });
		check("Windows intercept-reveal sub-switch is ON by default when enabled", (await interceptSwitch.getAttribute("aria-checked")) === "true");
		const winStatus = await page.evaluate(() => window.autorag.defaultFileManager.status());
		check("Windows Explorer watcher process is active", winStatus.interceptRevealActive === true, JSON.stringify(winStatus));

		// 1. Test real OS ShellExecute folder open via the live HKCU\Software\Classes\Folder\shell\open\command key!
		execFileSync("powershell.exe", ["-NoProfile", "-Command", `Start-Process -FilePath '${REVEAL_DIR.replaceAll("'", "''")}'`], {
			timeout: 15_000,
			windowsHide: true,
		});
		const shellExecRow = page.locator(`[data-path="${REVEAL_FILE.replaceAll("\\", "\\\\")}"]`).first();
		const shellExecOpened = await until(async () => (await shellExecRow.count()) > 0, 20_000);
		check("Windows ShellExecute(open, folder) routes via HKCU registry into running Dazzi", shellExecOpened !== false, REVEAL_DIR);
		await page.screenshot({ path: join(OUT, "02-win-opened-via-shellexecute.png") });

		// 2. Test Explorer /select,<file> interception when running in an interactive desktop session
		// (headless SSH session 0 denies Shell.Application.Windows() COM access).
		let canQueryShellWindows = false;
		try {
			execFileSync("powershell.exe", ["-NoProfile", "-Command", "$s = New-Object -ComObject Shell.Application; [void]$s.Windows()"], {
				timeout: 10_000,
				windowsHide: true,
			});
			canQueryShellWindows = true;
		} catch {
			canQueryShellWindows = false;
		}
		if (canQueryShellWindows) {
			await sleep(1500);
			const exp = spawn("explorer.exe", [`/select,${REVEAL_FILE}`], { detached: true, stdio: "ignore" });
			exp.unref();
			const revealed = await until(async () => (await shellExecRow.count()) > 0, 20_000);
			check("Windows Explorer /select,<file> intercepted and revealed in Dazzi", revealed !== false, REVEAL_FILE);
		} else {
			console.log("INFO Windows Explorer /select COM check skipped (non-interactive session 0 denies IShellWindows)");
		}
	}

	// Test `--autorag-default-open <folder>` handoff to running app (both OSes)
	const execPath = await app.evaluate(({ app: electronApp }) => process.execPath);
	const appPath = await app.evaluate(({ app: electronApp }) => electronApp.getAppPath());
	const isPackaged = await app.evaluate(({ app: electronApp }) => electronApp.isPackaged);
	const helperArgs = [
		...(isPackaged ? [] : [appPath]),
		`--user-data-dir=${USER_DATA}`,
		"--autorag-default-open",
		TARGET_DIR,
	];
	execFileSync(execPath, helperArgs, { timeout: 20_000, windowsHide: true });
	const openedRow = page.locator(`[data-path="${EXTRA_FILE.replaceAll("\\", "\\\\")}"]`).first();
	const opened = await until(async () => (await openedRow.count()) > 0, 15_000);
	check("--autorag-default-open hands folder to running Dazzi window", opened !== false, EXTRA_FILE);
	await page.screenshot({ path: join(OUT, "03-folder-opened-via-handoff.png") });

	if (isWindows && WIN_BAT_FILE && WIN_BAT_PROOF && WIN_ZIP_FILE && WIN_GODMODE_DIR) {
		// 1. Executable / batch file passed to `--autorag-default-open` runs natively (never hijacked into Dazzi).
		execFileSync(execPath, [...(isPackaged ? [] : [appPath]), `--user-data-dir=${USER_DATA}`, "--autorag-default-open", WIN_BAT_FILE], {
			timeout: 20_000,
			windowsHide: true,
		});
		const batExecuted = await until(() => existsSync(WIN_BAT_PROOF), 10_000);
		check("Windows executable (.bat) handed to --autorag-default-open runs natively", batExecuted === true, WIN_BAT_PROOF);

		// 2. Real OS Start-Process on .bat while HKCU Folder key is active still runs natively (never intercepted by Dazzi).
		rmSync(WIN_BAT_PROOF, { force: true });
		execFileSync("powershell.exe", ["-NoProfile", "-Command", `Start-Process -FilePath '${WIN_BAT_FILE.replaceAll("'", "''")}' -WindowStyle Hidden`], {
			timeout: 15_000,
			windowsHide: true,
		});
		const batShellExec = await until(() => existsSync(WIN_BAT_PROOF), 10_000);
		check("Windows ShellExecute on executable while Dazzi is default manager runs natively", batShellExec === true);

		// 3. Real .exe (`hostname.exe`), .zip CompressedFolder, and GodMode .{GUID} folder handed to --autorag-default-open are NOT hijacked into Dazzi.
		const winExePath = "C:\\Windows\\System32\\hostname.exe";
		execFileSync(execPath, [...(isPackaged ? [] : [appPath]), `--user-data-dir=${USER_DATA}`, "--autorag-default-open", winExePath], {
			timeout: 20_000,
			windowsHide: true,
		});
		execFileSync(execPath, [...(isPackaged ? [] : [appPath]), `--user-data-dir=${USER_DATA}`, "--autorag-default-open", WIN_ZIP_FILE], {
			timeout: 20_000,
			windowsHide: true,
		});
		execFileSync(execPath, [...(isPackaged ? [] : [appPath]), `--user-data-dir=${USER_DATA}`, "--autorag-default-open", WIN_GODMODE_DIR], {
			timeout: 20_000,
			windowsHide: true,
		});
		await sleep(800);
		const stillOnTargetDir = (await openedRow.count()) > 0;
		check("Windows .exe, .zip, and GodMode .{GUID} do NOT hijack active Dazzi tab", stillOnTargetDir === true);
		await page.screenshot({ path: join(OUT, "03b-win-exceptions-not-hijacked.png") });
	}

	// Turn OFF and verify clean OS restore
	await page.locator(".sidebar__item--settings").click();
	await dfmSwitch.waitFor({ timeout: 15_000 });
	await dfmSwitch.click();
	const disabledStatus = await until(async () => {
		const s = await page.evaluate(() => window.autorag.defaultFileManager.status());
		return !s.enabled && !s.osRegistered ? s : false;
	});
	check("toggling OFF restores OS default file manager", disabledStatus !== false, JSON.stringify(disabledStatus));
	if (isMac) {
		check("macOS NSFileViewer cleared on disable", readMacNsFileViewer() === "", readMacNsFileViewer());
		check("macOS Finder window watcher stopped on disable", disabledStatus !== false && disabledStatus.interceptRevealActive === false);
	}
	if (isWindows) {
		check("Windows HKCU Folder key removed on disable", readWinReg("HKCU\\Software\\Classes\\Folder\\shell\\open\\command") === "");
		check("Windows Explorer watcher stopped on disable", disabledStatus !== false && disabledStatus.interceptRevealActive === false);
	}
	await page.screenshot({ path: join(OUT, "04-settings-disabled.png") });
} catch (error) {
	console.error(error);
	failures += 1;
} finally {
	if (app !== undefined) await app.close().catch(() => {});
	if (isMac && MAC_DMG_MOUNT) {
		try {
			execFileSync("/usr/bin/hdiutil", ["detach", "-force", MAC_DMG_MOUNT], { timeout: 10_000 });
		} catch {
			// Already detached or never mounted.
		}
	}
	rmSync(WORK, { recursive: true, force: true });
	if (DESKTOP_FOLDER) rmSync(DESKTOP_FOLDER, { recursive: true, force: true });
}

if (failures > 0) {
	console.error(`FAIL default-file-manager: ${failures} check(s) failed`);
	process.exit(1);
}
console.log("PASS default-file-manager live E2E QA");
