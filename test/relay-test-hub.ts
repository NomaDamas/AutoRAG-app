import { type WebSocket as WsClient, WebSocketServer } from "ws";

/**
 * A minimal `dazzi-relay-v1` hub for live E2EE tests: same-account welcome, peer join/leave, and frame
 * forwarding. Like the hosted relay, it closes a sender's socket when one frame exceeds `maxPayload`.
 */
export async function startRelayTestHub(options: { readonly maxPayload?: number } = {}): Promise<{ readonly url: string; close(): Promise<void> }> {
	const devices = new Map<string, { socket: WsClient; info: Record<string, string> }>();
	const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", ...(options.maxPayload !== undefined ? { maxPayload: options.maxPayload } : {}) });
	await new Promise<void>((resolve) => wss.once("listening", resolve));
	const addr = wss.address();
	const port = typeof addr === "object" && addr !== null ? addr.port : 0;
	wss.on("connection", (socket, request) => {
		const params = new URL(request.url ?? "/", "http://hub").searchParams;
		const deviceId = params.get("deviceId") ?? "";
		const info = {
			deviceId,
			deviceName: params.get("deviceName") ?? "",
			platform: params.get("platform") ?? "",
			idPub: params.get("idPub") ?? "",
			gatewayId: params.get("gatewayId") ?? "",
		};
		const others = [...devices.values()].map((entry) => entry.info);
		devices.set(deviceId, { socket, info });
		socket.send(JSON.stringify({ type: "welcome", accountId: "acct", deviceId, gatewayId: info.gatewayId, peers: others }));
		for (const entry of devices.values()) {
			if (entry.info.deviceId !== deviceId) entry.socket.send(JSON.stringify({ type: "peer_joined", peer: info }));
		}
		socket.on("message", (raw) => {
			const msg = JSON.parse(String(raw)) as Record<string, unknown>;
			if (msg.type === "ping") {
				socket.send(JSON.stringify({ type: "pong" }));
				return;
			}
			const target = typeof msg.to === "string" ? devices.get(msg.to) : undefined;
			if (target) target.socket.send(JSON.stringify({ ...msg, from: deviceId }));
		});
		socket.on("close", () => {
			devices.delete(deviceId);
			for (const entry of devices.values()) entry.socket.send(JSON.stringify({ type: "peer_left", deviceId }));
		});
	});
	return {
		url: `http://127.0.0.1:${port}`,
		close: async () => {
			for (const d of devices.values()) d.socket.terminate();
			await new Promise<void>((resolve) => wss.close(() => resolve()));
		},
	};
}
