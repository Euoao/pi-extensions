# @euoao/pi-tailscale

**English** · [简体中文](./README.zh-CN.md)

Route Pi's supported HTTP requests through a Tailscale exit node without changing system routes. Pi processes using the same agent directory share one device, one login and one exit. The device registers as `pi-<hostname>` using the Pi host's short name (e.g. `pi-laptop`), falling back to `pi-agent` if unavailable. Tailscale may append a number to resolve name conflicts. **Routing starts off in each new Pi process.**

## Install the core

Installing this Pi package does **not** install or start its network core. Open `/ts` and select **Install core**, or run `/ts core install`. The panel can also check, update, reinstall and remove the core. Runtime updates are explicit—never performed at Pi startup.

**Verify without publishing.** Push plugin or runtime CI changes to `feat/pi-tailscale` or `main`. In [Actions](https://github.com/Euoao/pi-extensions/actions), open **Tailscale runtime** for that commit. Expect `verify` to pass and `release` to be skipped. Once the workflow is on the default branch, **Run workflow** also runs verification only. Neither path publishes to GitHub Releases or npm.

Download `pi-tailscale-runtime-linux-amd64` from the run's **Artifacts** within seven days. Unzip it and run this in the directory containing the `.tar.gz` and `.sha256` files:

```sh
archive=pi-tailscale-runtime-linux-amd64.tar.gz
sha256sum -c "$archive.sha256" && printf '/ts core install %s %s\n' "$PWD/$archive" "$(cut -d' ' -f1 "$archive.sha256")"
```

Compare the SHA-256 with the run summary. Paste the printed command into Pi, confirm, then run `/ts core status`. Do not unpack the `.tar.gz` itself. `/ts core check` does not discover verification artifacts.

Alternatively, build from the repository root:

```sh
npm install -w @euoao/pi-tailscale --include=dev --legacy-peer-deps --no-package-lock
npm run build -w @euoao/pi-tailscale
archive="$PWD/packages/pi-tailscale/dist/pi-tailscale-runtime-linux-amd64.tar.gz"
printf '/ts core install %s %s\n' "$archive" "$(sha256sum "$archive" | cut -d' ' -f1)"
```

Local archive installation prompts before running the executable. Published archives are pinned to the GitHub Release asset's SHA-256 digest. `/ts core update` refuses a downgrade. Updating or removing a running core requires routing off, no other connected Pi clients and no active tunnels; the core is health-checked before switching. If it fails to start, the old core is restored.

## Try it locally

Linux x86-64 only. Tested with Pi 1.10.0 and Node.js 24. Building from source requires Go with automatic toolchain selection or Go 1.27.4. You don't need root, a TUN device or a system Tailscale client. Your tailnet must have an [approved exit node](https://tailscale.com/docs/features/exit-nodes) that your account can use.

From the repository root:

```sh
pi -e "$PWD/packages/pi-tailscale"
```

For a persistent local install use `pi install "$PWD/packages/pi-tailscale"` instead of `pi -e ...`. Keep the checkout in place. Use `/reload` in an existing session. Install the core as described above before signing in.

1. `/ts login` — open the displayed link in a browser. Complete sign-in, then confirm in Pi. If you see `NeedsMachineAuth`, ask your admin to approve the corresponding `pi-<hostname>` device.
2. `/ts exit` — choose an online exit and confirm the shared change.
3. `/ts on` — enable routing in this process. Wait for `TS: <name>` before sending a prompt.
4. `/ts ip` — optionally check the public IP through the selected exit. Only this command contacts `https://api.ipify.org` for an IP check.

Open another Pi process with the same extension and run `/ts on` to use the same exit. No second login is needed while the device authorization remains valid.

## Commands

| Command | Scope | Effect |
| --- | --- | --- |
| `/ts` | Dashboard | View the device, tailnet, IP, routing, exit and shared settings. Use arrows to move, Enter to select, Esc to go back. Type `/ts ` with a trailing space for command hints. |
| `/ts devices` | Shared | Browse other online, unexpired peers. Type a name or IP to filter; `✓` marks the current exit. |
| `/ts settings` | Shared | View and toggle network preferences, or use `/ts settings <key> on\|off`. |
| `/ts status` | Both | Show this process's routing, node state, Tailscale IP, exit and connected Pi count (including instances with routing off). |
| `/ts core` | Shared | Inspect, install, update, reinstall or remove the separate Linux x64 core. Core updates are manual. |
| `/ts logs` | Shared | Last 10 tunnel attempts (UTC, exit ID, host, outcome and duration). In memory only, cleared on logout or daemon exit. No request paths, headers, bodies or login links. |
| `/ts login` | Shared | Sign in the embedded Tailscale device. Never paste the login URL into the conversation. |
| `/ts exit` | Shared | Confirm to switch or clear the exit. Clearing the exit also closes active tunnels and blocks new tunneled requests until an exit is selected again or this Pi instance uses `/ts off`. |
| `/ts on` | This process | Route new requests. If not ready, block them instead of using the previous route. |
| `/ts off` | This process | Restore Pi's original network behavior, including any prior proxy. Works without the daemon. |
| `/ts ip` | This process | Check public IP while routing is on. |
| `/ts logout` | Shared | Confirm to sign out and forget the exit. Instances with routing on stay blocked until setup is complete or they use `/ts off`. |

Use the commands in interactive Pi or an RPC client that supports extension dialogs. Routing survives `/reload` and `/new` in the same process, not quitting Pi. The footer refreshes every five seconds. `TS: blocked` means check `/ts status`, login and the selected exit. `/ts status` also retries starting a missing daemon. Exit status is not an Internet connectivity probe.

## Shared network settings

`Route this Pi` affects only the current process. The following switches affect the embedded node, not system Tailscale. Confirmation interrupts shared tunnels. Settings survive restarts and reset on logout. If the controls are missing with an older runtime, install the updated runtime using `/ts core`.

| Key | Default | Effect |
| --- | --- | --- |
| `accept-dns` | On | Accept tailnet DNS policy. Off queries only the selected exit's DNS proxy. Without that proxy, hostname requests fail rather than use host DNS. |
| `shields-up` | On | Block incoming connections to the embedded device. Off still enforces tailnet policy and does not start any services. |
| `exit-node-allow-lan-access` | Off | With a ready exit, allow direct connections to private IP literals on this computer's LAN. Excludes hostnames, loopback, the computer's own IPs and approved subnets on the selected exit. Logged as `LAN direct`. |

## When only exit B can reach the model

Run Pi on A and select B as the exit. B must also advertise an approved subnet covering the model IP. For example, `10.242.0.0/16` already covers `10.242.0.9`; no extra `/32` is needed. Check that your tailnet permits the Pi device on A to use the model port. Keep the hostname in the URL for TLS verification.

On A, check the core and selected exit's subnet count with `/ts status`. After `pi update`, a missing core can be reinstalled from `/ts core` without changing device state. Send a model request, then check `/ts logs`: `DNS:` means resolution failed, `route:` means the route was unavailable, `TCP:` means the connection failed. `TCP connected` does not imply TLS or API success. Redact internal hostnames and IPs before sharing logs.

## What gets routed

- The extension temporarily wraps the Pi CLI's global `fetch` and `WebSocket`. It tunnels new connections over a user-private Unix socket using HTTP CONNECT. TLS stays end to end. Except for the explicit LAN exception above, the helper dials pinned IPs only through the Tailscale userspace network stack. Private IPs require an approved, active non-default subnet route on the selected exit. Another peer's route does not count. An unavailable exit, DNS error or failed tunnel never falls through to a direct connection.
- This includes other extensions using those globals, not just chat. While enabled, new requests use the tunnel even if `HTTP_PROXY`, `HTTPS_PROXY` or `NO_PROXY` is configured. The embedded node accepts tailnet subnets while an exit is selected. More specific routes take precedence over the default exit. Loopback is always rejected inside the tunnel. A tailnet peer is reachable only when Tailscale has a route for it and the tailnet ACL permits the connection.
- This is **not a system VPN or a sandbox**. It does not force shell commands, external MCP processes, custom network stacks, previously captured APIs, requests made before activation or the helper's control traffic through the tunnel. Don't rely on it to cover arbitrary code. Use only trusted exits and extensions.

## State and removal

The optional core and its pinned `undici` runtime live under the plugin's `.runtime/` directory; Tailscale device keys remain in `<agent-dir>/pi-tailscale/`. Removing the core keeps device keys. Removing a managed npm/Git Pi package also deletes its `.runtime/`; update the core again from `/ts core` afterward. Pi does not delete local source checkouts on `pi remove <path>`, so that source's `.runtime/` remains until manually removed. Use `/ts logout` first only if you want to revoke the shared device. A core change is refused while another Pi client or tunnel is active. When migrating from a pre-runtime helper, close every Pi client for 60 seconds before the first managed install; the old helper has no safe stop command.

`<agent-dir>/pi-tailscale/` (default `~/.pi/agent/pi-tailscale/`) must be owned by you with mode `0700`. It contains `daemon.sock` and sensitive Tailscale state including device keys. Other processes running as you can access them. Do not share or commit this directory. For Unix socket paths over 107 bytes, use a shorter agent directory.

To remove a local install, first use `/ts logout` if you want to revoke the shared login, close all Pi instances, then run `pi remove "$PWD/packages/pi-tailscale"` from the repository root. Removing the package does not delete device state. After rebuilding the helper, let the old daemon exit before testing the new binary.

## Development

```sh
npm test -w @euoao/pi-tailscale
(cd packages/pi-tailscale/helper && go test -race -count=1 ./...)
npm pack -w @euoao/pi-tailscale --dry-run
```

Tests build a standalone runtime and cover installation, upgrades, busy-client refusal, rollback and removal through real Pi RPC processes. `TestPiExit` uses local control, DERP/STUN and mock HTTPS models. CLI-dependent tests skip locally without Pi but are required in CI.

Only pushing a `pi-tailscale-runtime-v<version>` tag matching `runtime-version` publishes the verified core. Even without GitHub's Latest badge, a stable release is eligible for online updates. `pi-tailscale@<version>` triggers npm publishing. Do not push either tag for verification.
