export interface TeamsMarkShape {
	readonly kind: "path" | "circle" | "polygon";
	readonly fill: string;
	readonly opacity?: number;
	readonly d?: string;
	readonly cx?: number;
	readonly cy?: number;
	readonly r?: number;
	readonly points?: string;
}

export const TEAMS_MARK_VIEWBOX = "0 0 256 239";

export const TEAMS_MARK: readonly TeamsMarkShape[] = [
	{
		kind: "path",
		fill: "#5059C9",
		d: "M178.563 89.302h66.125c6.248 0 11.312 5.065 11.312 11.312v60.231c0 22.96-18.613 41.574-41.573 41.574h-.197c-22.96.003-41.576-18.607-41.579-41.568V95.214c0-3.265 2.647-5.912 5.912-5.912z",
	},
	{ kind: "circle", fill: "#5059C9", cx: 223.256, cy: 50.605, r: 26.791 },
	{ kind: "circle", fill: "#7B83EB", cx: 139.907, cy: 38.698, r: 38.698 },
	{
		kind: "path",
		fill: "#7B83EB",
		d: "M191.506 89.302H82.355c-6.173.153-11.056 5.276-10.913 11.449v68.697c-.862 37.044 28.445 67.785 65.488 68.692 37.043-.907 66.35-31.648 65.489-68.692v-68.697c.143-6.173-4.74-11.296-10.913-11.449z",
	},
	{
		kind: "path",
		fill: "#000000",
		opacity: 0.15,
		d: "M136.93 89.302v90.315c-.045 5.998-4.896 10.85-10.895 10.895H74.597c-2.084-6.832-3.147-13.933-3.155-21.076v-68.703c-.143-6.163 4.732-11.278 10.895-11.431h54.593z",
	},
	{
		kind: "path",
		fill: "#4B53BC",
		d: "M10.913 53.581h109.151c6.027 0 10.913 4.886 10.913 10.913v109.151c0 6.027-4.886 10.913-10.913 10.913H10.913C4.886 184.558 0 179.672 0 173.645V64.494c0-6.027 4.886-10.913 10.913-10.913z",
	},
	{
		kind: "polygon",
		fill: "#FFFFFF",
		points: "94.208 95.125 72.388 95.125 72.388 154.541 58.487 154.541 58.487 95.125 36.769 95.125 36.769 83.599 94.208 83.599",
	},
];
