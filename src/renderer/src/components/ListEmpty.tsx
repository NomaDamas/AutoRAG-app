import type { ReactElement } from "react";
import dazziMarkMono from "../assets/dazzi-mark-mono.png";
import dazziMarkMonoDark from "../assets/dazzi-mark-mono-dark.png";

/**
 * The text a Finder list or icon grid shows when it has no rows. A search that found nothing centres it under the grey
 * sunflower the empty inspector draws (design-mockups/search-empty-sunflower.html), smaller here so the text leads; an
 * empty folder, Recents or tag keeps the plain line.
 */
export function ListEmpty({ text, searching }: { readonly text: string; readonly searching: boolean }): ReactElement {
	if (!searching) return <div className="list__empty py-40 px-12 text-ink-muted text-body text-center">{text}</div>;
	return (
		<div className="list__empty flex h-full flex-col items-center justify-center gap-10 px-24 pb-40 text-ink-muted text-body text-center break-keep">
			<img className="size-44 object-contain opacity-50 dark:hidden" src={dazziMarkMono} alt="" aria-hidden="true" draggable={false} />
			<img className="hidden size-44 object-contain dark:block" src={dazziMarkMonoDark} alt="" aria-hidden="true" draggable={false} />
			<p className="m-0">{text}</p>
		</div>
	);
}
