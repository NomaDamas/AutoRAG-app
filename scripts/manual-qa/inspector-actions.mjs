/**
 * The Inspector's file actions as the lanes drive them.
 *
 * The inspector shows one row of icon buttons (`.inspector-file-actions`, a `role="toolbar"`): index, Trash, copy
 * path, then what the file's type suggests. Each button carries `data-action="<id>"` (`openWith`, `compress`,
 * `extract`, `share`, `imageConvert`, `imageResize`, `videoConvert`, `reduceSize`, ...) and its accessible name is
 * the label. The row never wraps: when the buttons do not fit, the last place is a `data-action="more"` button
 * ("More") whose `role="menu"` lists the rest, so a lane that wants an action by id must look in both places.
 * "Open" and "AI Summary" are not in the row any more (a double click opens; the chat composer summarizes).
 */

/** The action row of the current selection. */
export const actionRow = (page) => page.locator(".inspector-file-actions");

/** Wait for the action row to be on screen (the selection's Info half is showing). */
export async function waitForActionRow(page, timeout = 30_000) {
	await actionRow(page).first().waitFor({ state: "visible", timeout });
}

const MORE_MENU = '[role="menu"][aria-label="More"]';

/**
 * Every action id the selection offers, in row order: the visible buttons, then those folded into the More menu.
 * Opens and closes the More menu to read it.
 */
export async function actionIds(page) {
	const row = actionRow(page).first();
	await row.waitFor({ state: "visible", timeout: 15_000 });
	const visible = await row.locator('[role="toolbar"] [data-action]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-action")));
	const ids = visible.filter((id) => id !== "more");
	if (visible.includes("more")) {
		await row.locator('[data-action="more"]').click();
		const menu = page.locator(MORE_MENU);
		await menu.waitFor({ state: "visible", timeout: 5_000 });
		ids.push(...(await menu.locator("[data-action]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-action")))));
		// The More button toggles its menu.
		await row.locator('[data-action="more"]').click();
		await menu.waitFor({ state: "detached", timeout: 5_000 });
	}
	return ids;
}

/** The ids that depend on the file's type: everything after the index, Trash and copy-path buttons. */
export async function typeActionIds(page) {
	return (await actionIds(page)).filter((id) => id !== "index" && id !== "trash" && id !== "copyPath");
}

/**
 * Click one action by id, wherever the row put it. A menu action (`compress`, `imageConvert`, `reduceSize` is
 * flat) then leaves its variant menu (`[role="menu"][aria-label="More actions"]`) open.
 */
export async function clickAction(page, id) {
	const row = actionRow(page).first();
	await row.waitFor({ state: "visible", timeout: 15_000 });
	const direct = row.locator(`[role="toolbar"] [data-action="${id}"]`);
	if ((await direct.count()) > 0) {
		await direct.click();
		return;
	}
	await row.locator('[data-action="more"]').click();
	const item = page.locator(`${MORE_MENU} [data-action="${id}"]`);
	await item.waitFor({ state: "visible", timeout: 5_000 });
	await item.click();
}

/** The variant menu a menu action opened: the labels of its items. */
export async function variantLabels(page) {
	const menu = page.locator('[role="menu"][aria-label="More actions"]');
	await menu.waitFor({ state: "visible", timeout: 10_000 });
	return menu.locator('[role="menuitem"] span.menu__label').allInnerTexts();
}
