# @euoao/pi-tailscale

**English** · [简体中文](./README.zh-CN.md)

Route Pi's supported HTTP requests through a Tailscale exit node without changing system routes. Pi processes using the same agent directory share one device, one login and one exit. The device registers as `pi-<hostname>` using the Pi host's short name (e.g. `pi-laptop`), falling back to `pi-agent` if unavailable. Tailscale may append a number to resolve name conflicts. **Routing starts off in each new Pi process.**

## Try it locally

Linux x86-64 only. Tested with Pi 1.10.0 and Node.js 24. Building from source requires Go with automatic toolchain selection or Go 1.27.4. You don't need root, a TUN device or a system Tailscale client. Your tailnet must have an [approved exit node](https://tailscale.com/docs/features/exit-nodes) that your account can use.

From the repository root:

```sh
npm install -w @euoao/pi-tailscale --legacy-peer-deps --no-package-lock
npm run build -w @euoao/pi-tailscale
pi -e "$PWD/packages/pi-tailscale"
```

For a persistent local install use `pi install "$PWD/packages/pi-tailscale"` instead of `pi -e ...`. Keep the checkout in place. Use `/reload` in an existing session.

1. `/ts login` — open the displayed link in a browser. Complete sign-in, then confirm in Pi. If you see `NeedsMachineAuth`, ask your admin to approve the corresponding `pi-<hostname>` device.
2. `/ts exit` — choose an online exit and confirm the shared change.
3. `/ts on` — enable routing in this process. Wait for `TS: <name>` before sending a prompt.
4. `/ts ip` — optionally check the public IP through the selected exit. Only this command contacts `https://api.ipify.org` for an IP check.

Open another Pi process with the same extension and run `/ts on` to use the same exit. No second login is needed while the device authorization remains valid.

## Commands

| Command | Scope | Effect |
| --- | --- | --- |
| `/ts` | This process | Open the menu. |
| `/ts status` | Both | Show this process's routing, node state, Tailscale IP, exit and connected Pi count (including instances with routing off). |
| `/ts logs` | Shared | Last 10 tunnel attempts (UTC, exit ID, host, outcome and duration). In memory only, cleared on logout or daemon exit. No request paths, headers, bodies or login links. |
| `/ts login` | Shared | Sign in the embedded Tailscale device. Never paste the login URL into the conversation. |
| `/ts exit` | Shared | Confirm to switch or clear the exit. Clearing the exit also closes active tunnels and blocks new tunneled requests until an exit is selected again or this Pi instance uses `/ts off`. |
| `/ts on` | This process | Route new requests. If not ready, block them instead of using the previous route. |
| `/ts off` | This process | Restore Pi's original network behavior, including any prior proxy. Works without the daemon. |
| `/ts ip` | This process | Check public IP while routing is on. |
| `/ts logout` | Shared | Confirm to sign out and forget the exit. Instances with routing on stay blocked until setup is complete or they use `/ts off`. |

Use the commands in interactive Pi or an RPC client that supports extension dialogs. Routing survives `/reload` and `/new` in the same process, not quitting Pi. The footer refreshes every five seconds. `TS: blocked` means check `/ts status`, login and the selected exit. `/ts status` also retries starting a missing daemon. Exit status is not an Internet connectivity probe.

## When only exit B can reach the model

Run Pi on A and select B as the exit. B must also advertise an approved subnet covering the model IP. For example, `10.242.0.0/16` already covers `10.242.0.9`; no extra `/32` is needed. Check that your tailnet permits the Pi device on A to use the model port. Keep the hostname in the URL for TLS verification.

On A, check the selected exit's subnet count with `/ts status`. If it says `Old helper`, rebuild, close every Pi sharing that agent directory, wait 60 seconds and restart. Send a model request, then check `/ts logs`: `DNS:` means resolution failed, `route:` means the route was unavailable, `TCP:` means the connection failed. `TCP connected` does not imply TLS or API success. Redact internal hostnames and IPs before sharing logs.

## What gets routed

- The extension temporarily wraps the Pi CLI's global `fetch` and `WebSocket`. It tunnels new connections over a user-private Unix socket using HTTP CONNECT. TLS stays end to end. The helper uses Tailscale DNS and dials pinned IPs only through the userspace network stack. Private IPs require an approved, active non-default subnet route on the selected exit. Another peer's route does not count. An unavailable exit, DNS error or failed tunnel never falls through to a direct connection.
- This includes other extensions using those globals, not just chat. While enabled, new requests use the tunnel even if `HTTP_PROXY`, `HTTPS_PROXY` or `NO_PROXY` is configured. The embedded node accepts tailnet subnets while an exit is selected. More specific routes take precedence over the default exit. Loopback is always rejected inside the tunnel. A tailnet peer is reachable only when Tailscale has a route for it and the tailnet ACL permits the connection.
- This is **not a system VPN or a sandbox**. It does not force shell commands, external MCP processes, custom network stacks, previously captured APIs, requests made before activation or the helper's control traffic through the tunnel. Don't rely on it to cover arbitrary code. Use only trusted exits and extensions.

## State and removal

The first session starts the helper. On a fresh installation it waits for `/ts login` before starting Tailscale. The last control connection closing starts a 60-second idle timeout. The next launch reuses the device and saved exit. A cleared exit remains clear after restart. Different `--agent-dir` paths have separate identities.

`<agent-dir>/pi-tailscale/` (default `~/.pi/agent/pi-tailscale/`) must be owned by you with mode `0700`. It contains `daemon.sock` and sensitive Tailscale state including device keys. Other processes running as you can access them. Do not share or commit this directory. For Unix socket paths over 107 bytes, use a shorter agent directory.

To remove a local install, first use `/ts logout` if you want to revoke the shared login, close all Pi instances, then run `pi remove "$PWD/packages/pi-tailscale"` from the repository root. Removing the package does not delete device state. After rebuilding the helper, let the old daemon exit before testing the new binary.

## Development

```sh
npm test -w @euoao/pi-tailscale
(cd packages/pi-tailscale/helper && go test -race -count=1 ./...)
npm pack -w @euoao/pi-tailscale --dry-run
```

Tests use local control, DERP/STUN and mock HTTPS model servers. `TestPiExit` runs two actual Pi CLI processes when `pi` is on `PATH`; otherwise it skips. No real account or API key is needed. `prepack` builds the Linux x64 helper into `bin/`; the binary is not tracked in Git.
