import type { ReactElement } from "react";

/**
 * The text a Finder list or icon grid shows when it has no rows (an empty folder, Recents, a tag, a search that found
 * nothing), centred in the list so the empty area reads as empty on purpose. No sunflower here: the empty inspector beside
 * it already draws one, and a window shows one at a time (design-mockups/one-sunflower.html, option 2).
 */
export function ListEmpty({ text }: { readonly text: string }): ReactElement {
	return (
		<div className="list__empty flex h-full flex-col items-center justify-center px-24 pb-40 text-ink-muted text-body text-center break-keep">
			<p className="m-0">{text}</p>
		</div>
	);
}
