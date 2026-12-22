# Pi Tailnet

**English** · [简体中文](./README.zh-CN.md)

Route supported Pi requests through a Tailscale exit node without changing the network settings of your computer. You can use the exit in one terminal and keep another Pi process on its original connection.

**Requirements:** Linux x86-64, [Pi](https://pi.dev/), Node.js 22.19 or later, and an [approved Tailscale exit node](https://tailscale.com/docs/features/exit-nodes) your account can use. No root access, TUN device, system Tailscale client or Go installation is required.

## Get connected

**1. Install the extension** in your terminal:

```sh
pi install npm:@euoao/pi-tailnet
```

Start Pi, or run `/reload` in an open session. Installing the extension does **not** download or start the network core.

**2. Open `/ts` in Pi.** Use the arrow keys to move, `Enter` to select and `Esc` to go back. Follow these steps in order, or run the commands individually:

| Step | In the dashboard | Command |
| --- | --- | --- |
| Install the network core | **Install core** → confirm the GitHub download | `/ts core install` |
| Authorize this device | **Sign in** → complete login in your browser, then confirm in Pi | `/ts login` |
| Choose an online exit | **Exit node** → select a device and confirm | `/ts exit` |
| Enable routing here | **Route this Pi** → On | `/ts on` |

**3. Verify the connection.** Wait for `TS: <exit name>` in the footer, then run `/ts status`. For an optional public IP check, `/ts ip` contacts `https://api.ipify.org` through the exit. The footer shows routing readiness, not internet connectivity.

To return to your original connection, run **`/ts off`**. This works even if the core is unavailable.

## What changes for other Pi sessions?

| Scope | Behavior |
| --- | --- |
| This process | Routing starts **off**. `/reload` and `/new` preserve your choice; quitting Pi resets it. |
| Same Pi agent directory | Processes share one device, login, exit and network preferences. In a second terminal, run `/ts on` to reuse the exit. |
| Other applications | The extension does not change system routes or your system Tailscale settings. |

Changing the shared exit or network settings interrupts active tunnels. Clearing the exit or signing out leaves opted-in processes **blocked** until the exit is ready again or you run `/ts off` in each process.

## Commands

Type `/ts ` with a trailing space to see suggestions. Commands work in interactive Pi and RPC clients that support extension dialogs.

| Command | Use it to… |
| --- | --- |
| `/ts status` | Check routing, device state, Tailscale IP, exit, approved subnet count, core version and connected Pi clients, including those with routing off. |
| `/ts devices` | Find online, unexpired peers by name or IP. `✓` marks the selected exit. |
| `/ts exit` | Switch exits or choose **None** to clear the shared exit. |
| `/ts settings` | Review or change the shared network preferences below. |
| `/ts logs` | Inspect the last 10 tunnel attempts, including host, exit ID, UTC time, result and duration. |
| `/ts core` | Check, install, update, repair or remove the network core. |
| `/ts logout` | Sign out the shared device and clear the saved exit. |

## What gets routed?

The extension routes new connections made through Pi's global `fetch` and `WebSocket`, including those made by other extensions using these APIs. While enabled, this replaces `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` for those requests. `/ts off` restores the previous behavior. TLS stays end to end.

If the exit becomes unavailable or DNS or tunnel setup fails, affected requests fail rather than silently switching to a direct connection. Loopback is rejected. Tailnet access still depends on routes and access policy. Use only trusted exits and extensions.

**This is not a system VPN or a sandbox.** It does not cover shell commands, external MCP processes, SDKs with their own network stacks, previously captured APIs, requests started before activation or the core's control traffic.

### Shared network preferences

Use `/ts settings` or a command such as `/ts settings shields-up on`. Preferences survive restarts and reset on logout.

| Option | Default | Behavior |
| --- | --- | --- |
| `accept-dns` | On | Use tailnet DNS policy. When off, use only the exit's DNS proxy. If unavailable, hostname lookups fail instead of using host DNS. |
| `shields-up` | On | Block incoming connections to the extension's device. Turning it off does not start services or bypass tailnet policy. |
| `exit-node-allow-lan-access` | Off | With a ready exit, allow direct connections to private IP literals on the local LAN. Excludes hostnames, loopback, this host and approved subnets on the exit. Logs show `LAN direct`. |

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| `NeedsMachineAuth` | Ask your admin to approve `pi-<hostname>` in Tailscale. The name uses the short hostname, falls back to `pi-agent` and may have a numeric suffix. |
| `TS: blocked` | Run `/ts status` to retry starting the core. Check login and select an online exit. Use `/ts off` if you want the original route. |
| A private model endpoint is unreachable | The selected exit must also advertise an approved, active subnet covering the destination. Another peer's subnet or the default exit route alone is not enough. Check access to the model port and keep the hostname in the URL for TLS. |
| A request fails despite a ready exit | Check `/ts logs`: `DNS:` means name resolution failed, `route:` means no usable route, `TCP:` means connection failed. `TCP connected` does not verify TLS or the API. |
| Core busy or version mismatch | Finish pending requests, run `/ts off`, close other Pi clients and retry. If a different core is still running, close all clients for 60 seconds. |

### Offline core installation

Download `pi-tailnet-runtime-linux-amd64.tar.gz` and its `.sha256` file from a stable **`pi-tailnet-runtime-v…`** [GitHub release](https://github.com/Euoao/pi-extensions/releases). In the download directory, verify the archive:

```sh
sha256sum -c pi-tailnet-runtime-linux-amd64.tar.gz.sha256
```

Leave the archive compressed. If it is in Pi's working directory, run the following command in Pi. Otherwise, adjust the path. Only confirm if you trust the source.

```text
/ts core install ./pi-tailnet-runtime-linux-amd64.tar.gz
/ts core status
```

## Updates and removal

- **Extension:** run `pi update npm:@euoao/pi-tailnet` in your terminal, then `/reload` in Pi. If the core is missing after an update, run `/ts core install` again. Your device state is separate.
- **Core:** use `/ts core check` and `/ts core update`. Updates are manual. Online installs verify the GitHub asset's SHA-256 digest. Updates refuse downgrades and restore the previous core if the new one fails its startup check. Turn routing off and close other clients and active tunnels before changing the core.
- **Remove the core only:** `/ts core remove` keeps the device keys and exit selection.
- **Uninstall:** run `/ts logout` first if you want to revoke the shared login. Close Pi instances, then run `pi remove npm:@euoao/pi-tailnet` in your terminal. Removing the managed package removes its `.runtime/` directory, not the device state.

### Privacy and local state

Keep login links private. Logs are held in memory until logout or core exit. They omit request paths, headers, bodies and login links, but may include internal hostnames and IPs. Redact these before sharing.

New installs use `<agent-dir>/pi-tailnet/` (default `~/.pi/agent/pi-tailnet/`). If only the pre-release `pi-tailscale/` directory exists, Pi Tailnet reuses it. This directory contains device keys and `daemon.sock`. It must be owned by you with permissions `0700`. Other processes running as your user can access it. Do not share or commit it. If the socket path exceeds 107 bytes, use a shorter agent directory.
