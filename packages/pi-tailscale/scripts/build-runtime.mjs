import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Build on Linux x64");
const require = createRequire(import.meta.url);
const dist = resolve("dist");
const version = process.env.PI_TAILSCALE_CORE_VERSION ?? readFileSync(new URL("../runtime-version", import.meta.url), "utf8").trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid core version");
mkdirSync(dist, { recursive: true });
const stage = mkdtempSync(join(dist, "build-"));
try {
	const binary = join(stage, "bin/pi-tailscale");
	execFileSync("go", ["build", "-trimpath", `-ldflags=-s -w -X main.coreVersion=${version}`, "-o", binary, "."], {
		cwd: "helper", env: { ...process.env, CGO_ENABLED: "0", GOOS: "linux", GOARCH: "amd64" }, stdio: "inherit",
	});
	const manifest = {
		...JSON.parse(execFileSync(binary, ["--version"], { encoding: "utf8" })),
		platform: process.platform, arch: process.arch,
		tailscale: execFileSync("go", ["list", "-m", "-f", "{{.Version}}", "tailscale.com"], { cwd: "helper", encoding: "utf8" }).trim(),
		undici: require("undici/package.json").version,
	};
	if (manifest.undici !== require("../package.json").devDependencies.undici) throw new Error("Install the pinned undici version first");
	cpSync(dirname(require.resolve("undici/package.json")), join(stage, "node_modules/undici"), { recursive: true });
	writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
	const name = "pi-tailscale-runtime-linux-amd64.tar.gz";
	const archive = join(dist, name);
	execFileSync("tar", ["--format=ustar", "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "-czf", archive, "-C", stage, "manifest.json", "bin", "node_modules"]);
	const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
	writeFileSync(`${archive}.sha256`, `${digest}  ${name}\n`);
	console.log(manifest, archive, digest);
} finally {
	rmSync(stage, { recursive: true, force: true });
}
