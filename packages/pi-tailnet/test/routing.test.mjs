import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { install, ProxyAgent } from "undici";
import { Daemon } from "../src/daemon.ts";
import { intercept, route } from "../src/proxy.ts";

// Match the global fetch and WebSocket installed by the Pi CLI.
install();

test("use pi-tailnet for new installs and reuse existing pre-release state", async t => {
	const { home, daemon } = await fixture(t);
	assert.equal(daemon.socket, join(home, "pi-tailnet/daemon.sock"));
	await mkdir(join(home, "pi-tailscale"), { mode: 0o700 });
	assert.equal(new Daemon(home).socket, join(home, "pi-tailscale/daemon.sock"));
	await daemon.prepare();
	assert.equal(new Daemon(home).socket, daemon.socket);
});

async function fixture(t) {
	const home = await mkdtemp(join(tmpdir(), "pi-ts-"));
	const daemon = new Daemon(home);
	const server = createServer((req, res) => {
		res.setHeader("content-type", "application/json");
		res.end(JSON.stringify({ path: req.url }));
	});
	t.after(async () => {
		daemon.close();
		server.close();
		await rm(home, { recursive: true, force: true });
	});
	return { home, daemon, server };
}

test("control calls share one lease and release it on shutdown", async t => {
	const { daemon, server } = await fixture(t);
	await mkdir(join(daemon.socket, ".."), { mode: 0o700 });
	let count = 0;
	server.on("connection", () => count++);
	server.listen(daemon.socket);
	await once(server, "listening");
	assert.equal((await daemon.attach("unused")).path, "/status");
	assert.equal((await daemon.call("exit", "id&extra")).path, "/exit?id=id%26extra");
	assert.equal(count, 1);
	daemon.close();
	await assert.rejects(daemon.call("status"), { name: "AbortError" });
});

test("per-process routing tunnels fetch and WebSocket, never changes proxy env and restores both globals", async t => {
	const { home, server } = await fixture(t);
	const socket = join(home, "test.sock");
	const before = { fetch, WebSocket, env: process.env.HTTPS_PROXY };
	const targets = [];
	server.on("connect", (req, conn) => {
		targets.push(req.url);
		conn.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		conn.once("data", () => conn.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK"));
	});
	server.listen(socket);
	await once(server, "listening");
	const restore = route(socket, ProxyAgent);
	t.after(restore);
	assert.equal(await (await fetch("http://model.invalid/chat")).text(), "OK");
	const ws = new WebSocket("ws://ws.invalid");
	await new Promise(resolve => ws.addEventListener("error", resolve, { once: true }));
	assert.deepEqual(targets, ["model.invalid:80", "ws.invalid:80"]);
	assert.equal(process.env.HTTPS_PROXY, before.env);
	await restore();
	assert.equal(fetch, before.fetch);
	assert.equal(WebSocket, before.WebSocket);
});

test("a broken runtime after reload blocks both transports until /ts off", async () => {
	const before = { fetch, WebSocket };
	const restore = intercept();
	try {
		await assert.rejects(fetch("https://model.invalid"), /runtime unavailable/);
		assert.throws(() => new WebSocket("wss://model.invalid"), /runtime unavailable/);
	} finally {
		await restore();
	}
	assert.equal(fetch, before.fetch);
	assert.equal(WebSocket, before.WebSocket);
});

test("a missing daemon never falls back to an otherwise reachable endpoint", async t => {
	const { daemon, server } = await fixture(t);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const url = `http://127.0.0.1:${server.address().port}/`;
	assert.equal((await fetch(url)).status, 200);
	const restore = route(daemon.socket, ProxyAgent);
	t.after(restore);
	await assert.rejects(fetch(url, { signal: AbortSignal.timeout(2_000) }), err => err.cause?.code === "ENOENT");
});
