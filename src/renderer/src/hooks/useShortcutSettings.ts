import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";
import {
	DEFAULT_SHORTCUT_SETTINGS,
	formatShortcutChord,
	resolveEffectiveShortcuts,
	type ShortcutId,
	type ShortcutSettings,
} from "../../../shared/shortcuts-contract";
import { inputPlatform } from "../lib/shortcuts";

export const ShortcutSettingsContext = createContext<ShortcutSettings>(DEFAULT_SHORTCUT_SETTINGS);

export function useShortcutSettings(): ShortcutSettings {
	return useContext(ShortcutSettingsContext);
}

/** Formats the active shortcut for `id` on the current platform (`⌘F`, `Ctrl+F`, `F2`, …). */
export function useFormattedShortcut(id: ShortcutId, platform: string = inputPlatform()): string {
	const shortcuts = useShortcutSettings();
	const effective = resolveEffectiveShortcuts(shortcuts);
	return formatShortcutChord(effective[id], platform);
}

/**
 * A button's tooltip that names the key doing the same thing, the way the view buttons show theirs: `Hide sidebar (⌥⌘S)`.
 * The key follows Settings → Shortcuts; without a binding the tooltip is the label alone.
 */
export function useShortcutTitle(id: ShortcutId, label: string, platform: string = inputPlatform()): string {
	const { t } = useTranslation();
	const shortcut = useFormattedShortcut(id, platform);
	return shortcut === "" ? label : t("toolbar.withShortcut", { label, shortcut });
}
