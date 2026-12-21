# @euoao/pi-tailscale

**English** · [简体中文](./README.zh-CN.md)

Route Pi's supported HTTP requests through a Tailscale exit node without changing system routes. Pi processes using the same agent directory share one device (`pi-agent`), one login and one exit. **Routing starts off in each new Pi process.**

## Try it locally

Linux x86-64 only. Tested with Pi 1.10.0 and Node.js 24. Building from source requires Go with automatic toolchain selection or Go 1.27.4. You don't need root, a TUN device or a system Tailscale client. Your tailnet must have an [approved exit node](https://tailscale.com/docs/features/exit-nodes) that your account can use.

From the repository root:

```sh
npm install -w @euoao/pi-tailscale --legacy-peer-deps --no-package-lock
npm run build -w @euoao/pi-tailscale
pi -e "$PWD/packages/pi-tailscale"
```

For a persistent local install use `pi install "$PWD/packages/pi-tailscale"` instead of `pi -e ...`. Keep the checkout in place. Use `/reload` in an existing session.

1. `/ts login` — open the displayed link in a browser. Complete sign-in, then confirm in Pi. If you see `NeedsMachineAuth`, ask your admin to approve `pi-agent`.
2. `/ts exit` — choose an online exit and confirm the shared change.
3. `/ts on` — enable routing in this process. Wait for `TS: <name>` before sending a prompt.
4. `/ts ip` — optionally check the public IP through the selected exit. Only this command contacts `https://api.ipify.org` for an IP check.

Open another Pi process with the same extension and run `/ts on` to use the same exit. No second login is needed while the device authorization remains valid.

## Commands

| Command | Scope | Effect |
| --- | --- | --- |
| `/ts` | This process | Open the menu. |
| `/ts status` | Both | Show this process's routing, node state, Tailscale IP, exit and connected Pi count (including instances with routing off). |
| `/ts login` | Shared | Sign in the embedded Tailscale device. Never paste the login URL into the conversation. |
| `/ts exit` | Shared | Switch the exit after confirmation. **Closes active proxied connections**, including other instances' streams. |
| `/ts on` | This process | Route new requests. If not ready, block them instead of using the previous route. |
| `/ts off` | This process | Restore Pi's original network behavior, including any prior proxy. Works without the daemon. |
| `/ts ip` | This process | Check public IP while routing is on. |
| `/ts logout` | Shared | Confirm to sign out and forget the exit. Instances with routing on stay blocked until setup is complete or they use `/ts off`. |

Use the commands in interactive Pi or an RPC client that supports extension dialogs. The switch survives `/reload` and `/new` in the same process, not quitting Pi. The footer refreshes every five seconds. `TS: blocked` means check `/ts status`, login and the selected exit. `/ts status` also retries starting a missing daemon. Exit status is not an Internet connectivity probe.

## What gets routed

- The extension temporarily wraps the Pi CLI's global `fetch` and `WebSocket`. It tunnels new connections over a user-private Unix socket using HTTP CONNECT. TLS stays end to end. The helper uses Tailscale DNS and dials only through the userspace network stack. An unavailable exit, missing DNS route or failed tunnel is not retried over the host connection.
- This includes other extensions using those globals, not just chat. While enabled, the tunnel takes precedence over `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` for these calls. Loopback, private and Tailscale destinations are **not** a direct-connection exception; they are rejected. Use `/ts off` for a local or private model endpoint.
- This is **not a system VPN or a sandbox**. It does not force shell commands, external MCP processes, custom network stacks, previously captured APIs, requests made before activation or the helper's control traffic through the tunnel. Don't rely on it to cover arbitrary code. Use only trusted exits and extensions.

## State and removal

The first session starts the helper. On a fresh installation it waits for `/ts login` before starting Tailscale. The last control connection closing starts a 60-second idle timeout. The next launch reuses the device and saved exit. Different `--agent-dir` paths have separate identities.

`<agent-dir>/pi-tailscale/` (default `~/.pi/agent/pi-tailscale/`) must be owned by you with mode `0700`. It contains `daemon.sock` and sensitive Tailscale state including device keys. Other processes running as you can access them. Do not share or commit this directory. For Unix socket paths over 107 bytes, use a shorter agent directory.

To remove a local install, first use `/ts logout` if you want to revoke the shared login, close all Pi instances, then run `pi remove "$PWD/packages/pi-tailscale"` from the repository root. Removing the package does not delete device state. After rebuilding the helper, let the old daemon exit before testing the new binary.

## Development

```sh
npm test -w @euoao/pi-tailscale
(cd packages/pi-tailscale/helper && go test -race -count=1 ./...)
npm pack -w @euoao/pi-tailscale --dry-run
```

Tests use local control, DERP/STUN and mock HTTPS model servers. `TestPiExit` runs two actual Pi CLI processes when `pi` is on `PATH`; otherwise it skips. No real account or API key is needed. `prepack` builds the Linux x64 helper into `bin/`; the binary is not tracked in Git.
