// Called by TestPiExit with an isolated agent directory and in-process test tailnet.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const home = process.argv[2];
assert.ok(home && home === process.env.HOME && process.env.NODE_EXTRA_CA_CERTS === join(home, "cert.pem"), "Run via go test");
// Go already serves the test daemon. Give the two Pi processes a private runtime, never the developer's installation.
const extension = join(home, "extension");
for (const name of ["index.ts", "src", "package.json"]) {
	await cp(new URL(`../${name}`, import.meta.url), join(extension, name), { recursive: true });
}
const dir = join(extension, ".runtime/core-test01");
await mkdir(join(dir, "node_modules"), { recursive: true });
await mkdir(join(dir, "bin"));
await symlink(dirname(createRequire(import.meta.url).resolve("undici/package.json")), join(dir, "node_modules/undici"));
await symlink("/bin/false", join(dir, "bin/pi-tailscale"));
await writeFile(join(dir, "manifest.json"), JSON.stringify({ version: process.argv[3], protocol: 1, tailscale: "v1.106.4", undici: "8.12.4", platform: "linux", arch: "x64" }));
await writeFile(join(dir, "../current"), "core-test01");
const reload = join(home, "reload.ts");
await writeFile(reload, `export default pi => pi.registerCommand("test-reload", { handler: (_, ctx) => ctx.reload() });`, { flag: "wx" });
await writeFile(join(home, "settings.json"), JSON.stringify({ retry: { enabled: false }, cacheWarming: "off" }), { flag: "wx" });
await writeFile(join(home, "models.json"), JSON.stringify({
	providers: {
		example: { baseUrl: "https://model.example.com/v1", apiKey: "dummy", api: "openai-responses", models: [{ id: "mock" }] },
		intranet: { baseUrl: "https://office.example.com/v1", apiKey: "dummy", api: "openai-responses", models: [{ id: "mock" }] },
		private: { baseUrl: "https://private.example.com/v1", apiKey: "dummy", api: "openai-responses", models: [{ id: "mock" }] },
	},
}), { flag: "wx" });

function start() {
	const proc = spawn("pi", ["--agent-dir", home, "--offline", "--mode", "rpc", "--no-session", "-ne", "-ns", "-nt", "-np", "-nc",
		"--no-themes", "--model", "example/mock", "-e", extension, "-e", reload], { cwd: home, stdio: ["pipe", "pipe", "inherit"] });
	const send = value => proc.stdin.write(JSON.stringify(value) + "\n");
	async function* events() {
		let buf = "";
		for await (const data of proc.stdout.setEncoding("utf8")) {
			buf += data;
			while (buf.includes("\n")) {
				const i = buf.indexOf("\n");
				const line = buf.slice(0, i);
				buf = buf.slice(i + 1);
				yield JSON.parse(line);
			}
		}
	}
	const stream = events();
	async function prompt(message, exit, confirmed = true) {
		const newSession = message === "new_session";
		const model = message === "set_model";
		if (model) send({ type: "set_model", provider: exit, modelId: "mock" });
		else send(newSession ? { type: "new_session" } : { type: "prompt", message });
		let result = "";
		let asked = false;
		for (;;) {
			const { value: e } = await stream.next();
			assert.ok(e, `Pi closed during ${message}`);
			if (e.type === "extension_error") assert.fail(e.error);
			if (e.method === "select") {
				const value = e.options.find(o => o.includes(exit));
				assert.ok(value, `missing ${exit} in ${e.options}`);
				send({ type: "extension_ui_response", id: e.id, value });
			}
			if (e.method === "confirm") {
				assert.match(e.message, /2 Pi instance/);
				asked = true;
				send({ type: "extension_ui_response", id: e.id, confirmed });
			}
			if (e.method === "notify") {
				assert.notEqual(e.notifyType, "error", e.message);
				result = e.message;
			}
			if (e.type === "response") {
				assert.ok(e.success, e.error);
				if (model) return assert.equal(e.data.provider, exit);
				if (newSession) return assert.equal(e.data.cancelled, false);
				if (message.startsWith("/")) {
					assert.equal(e.data.disposition, "handled");
					if (exit || message === "/ts logout" || message.startsWith("/ts settings")) assert.ok(asked);
					return result;
				}
			}
			if (e.assistantMessageEvent?.type === "text_delta") result += e.assistantMessageEvent.delta;
			if (e.type === "message_end" && e.message.stopReason === "error") result = e.message.errorMessage;
			if (e.type === "agent_settled") return result;
		}
	}
	return { prompt, async close() {
		if (proc.exitCode !== null) return;
		const done = once(proc, "exit");
		proc.stdin.end();
		await done;
	} };
}

const a = start(), b = start();
try {
	await Promise.all([a.prompt("/ts status"), b.prompt("/ts status")]);
	assert.match(await a.prompt("/ts login"), /Running.*2 Pi instance/);
	assert.match(await a.prompt("/ts on"), /blocked/);
	assert.match(await a.prompt("blocked"), /error|failed/i);
	assert.match(await a.prompt("/ts exit", "tokyo"), /Exit: tokyo/);
	assert.equal(await a.prompt("stream"), "tokyo");
	assert.equal(await b.prompt("untouched"), "original");
	await b.prompt("/ts on");
	assert.equal(await b.prompt("same exit"), "tokyo");
	const peers = await a.prompt("/ts devices");
	assert.match(peers, /✓ tokyo · 100\./);
	assert.match(peers, /● london · 100\./);
	assert.match(await a.prompt("/ts settings", "Shields Up", false), /shields-up: on/);
	assert.match(await a.prompt("/ts settings accept-dns off"), /accept-dns: off/);
	assert.match(await b.prompt("/ts status"), /accept-dns: off/);
	assert.equal(await b.prompt("exit DNS without tailnet DNS"), "tokyo");
	assert.match(await b.prompt("/ts settings exit-node-allow-lan-access on"), /exit-node-allow-lan-access: on/);
	assert.match(await a.prompt("/ts settings shields-up off"), /shields-up: off/);
	await a.prompt("/ts exit", "None", false);
	assert.equal(await b.prompt("cancel clear"), "tokyo");
	assert.match(await a.prompt("/ts exit", "None"), /Exit: none/);
	assert.match(await b.prompt("/ts status"), /on \(blocked\).*\nShared node: Running.*\nExit: none/);
	assert.match(await b.prompt("no shared exit"), /error|failed/i);
	await b.prompt("/ts exit", "tokyo");
	assert.match(await b.prompt("/ts status"), /accept-dns: off · shields-up: off · exit-node-allow-lan-access: on/);
	await b.prompt("/ts settings shields-up on");
	await b.prompt("/ts settings exit-node-allow-lan-access off");
	await b.prompt("/ts settings accept-dns on");
	await b.prompt("/ts exit", "london", false);
	assert.equal(await a.prompt("cancel"), "tokyo");
	await b.prompt("/ts exit", "london");
	assert.equal(await a.prompt("switch"), "london");
	await a.prompt("/test-reload");
	assert.equal(await a.prompt("reload"), "london");
	await a.prompt("new_session");
	assert.match(await a.prompt("/ts status"), /This Pi: on\n.*2 Pi instance/);
	assert.equal(await a.prompt("after session replacement"), "london");
	await a.prompt("set_model", "intranet");
	assert.match(await a.prompt("/ts status"), /Approved exit subnets: 1/);
	assert.equal(await a.prompt("London DNS and approved /16"), "london");
	await b.prompt("/ts exit", "tokyo");
	assert.match(await a.prompt("no office DNS on Tokyo"), /Proxy response \(502\)/);
	await b.prompt("/ts exit", "london");
	assert.equal(await a.prompt("back on the office exit"), "london");
	await a.prompt("set_model", "private");
	assert.match(await a.prompt("private rejected"), /Proxy response \(403\)/);
	const logs = await a.prompt("/ts logs");
	assert.match(logs, /office\.example\.com TCP connected: 10\.242\.0\.9:443/);
	assert.match(logs, /office\.example\.com DNS: RCodeNameError/);
	assert.match(logs, /private\.example\.com route: 10\.1\.0\.9: no approved subnet/);
	assert.doesNotMatch(logs, /dummy|private rejected|\/v1\/|Bearer/);
	assert.ok(logs.split("\n").length <= 10);
	await a.prompt("set_model", "example");
	await a.prompt("/ts off");
	assert.equal(await a.prompt("restore"), "original");
	assert.equal(await b.prompt("still routed"), "london");
	await a.prompt("/ts logout", undefined, false);
	assert.equal(await b.prompt("still signed in"), "london");
	await a.prompt("/ts logout");
	assert.match(await a.prompt("/ts logs"), /No recent tunnel attempts/);
	assert.match(await b.prompt("blocked again"), /error|failed/i);
} finally {
	await Promise.all([a.close(), b.close()]);
}
