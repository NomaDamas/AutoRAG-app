// Stands in for parse-worker.mjs: the document's text picks the behavior.
// A path request (no bytes) reads the first 16 bytes of the file itself, as the real worker reads the whole file.
import { openSync, readSync, closeSync } from "node:fs";
import { parentPort } from "node:worker_threads";

function head(path) {
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.alloc(16);
		const read = readSync(fd, buffer, 0, 16, 0);
		return buffer.subarray(0, read).toString("utf8").replace(/\0+$/u, "");
	} finally {
		closeSync(fd);
	}
}

parentPort.on("message", ({ id, bytes, path }) => {
	const fromPath = bytes === undefined;
	const mode = fromPath ? head(path) : new TextDecoder().decode(bytes.subarray(0, 16)).replace(/\0+$/u, "");
	if (mode === "spin") for (;;) {}
	if (mode === "oom") {
		const hoard = [];
		for (;;) hoard.push(new Array(1_000_000).fill("x"));
	}
	if (mode === "throw") {
		parentPort.postMessage({ id, thrown: "kaboom" });
		return;
	}
	parentPort.postMessage({ id, result: { success: true, markdown: `parsed ${fromPath ? "path:" : ""}${mode}` } });
});
parentPort.postMessage({ ready: true });
