import { ProxyAgent } from "undici";

// Pi can replace its global dispatcher on /reload or when changing idle timeouts.
// Pin the dispatcher on each request instead of changing process.env or Pi settings.
export function route(socket: string, idleMs?: number | "disabled") {
	const timeout = idleMs === "disabled" ? 0 : idleMs;
	const dispatcher = new ProxyAgent({
		uri: "http://localhost:1", proxyTls: { socketPath: socket }, proxyTunnel: true,
		allowH2: false, headersTimeout: timeout, bodyTimeout: timeout,
	});
	const originalFetch = globalThis.fetch;
	const originalSocket = globalThis.WebSocket;
	const fetch: typeof originalFetch = (input, init) => {
		const options = { ...init, dispatcher };
		return originalFetch(input, options);
	};
	const webSocket = new Proxy(originalSocket, {
		construct(target, [url, init], ctor) {
			const options = typeof init === "string" || Array.isArray(init) ? { protocols: init } : init;
			return Reflect.construct(target, [url, { ...options, dispatcher }], ctor);
		},
	});
	globalThis.fetch = fetch;
	globalThis.WebSocket = webSocket;
	return async () => {
		if (globalThis.fetch === fetch) globalThis.fetch = originalFetch;
		if (globalThis.WebSocket === webSocket) globalThis.WebSocket = originalSocket;
		await dispatcher.destroy();
	};
}
