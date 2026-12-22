# Pi Extensions

**English** · [简体中文](./README.zh-CN.md)

Two independent extensions for [Pi](https://pi.dev/). Install only the one you need. Run `pi install` in your terminal, then start Pi or run `/reload` in an open session.

## Command Browser

**Find a command without remembering which plugin added it.** Search names and descriptions, expand subcommands, and put a selection in the editor without running it. Translation is optional and uses a model you choose.

```sh
pi install npm:@euoao/pi-command-browser
```

Open `/commands`, press `/` to search, then press `Enter` to keep the filter. Select a command and press `Space` to see its suggestions. Use `/commands-settings` to configure translation.

[Command Browser guide](./packages/pi-command-browser/README.md) · [npm](https://www.npmjs.com/package/@euoao/pi-command-browser)

## Tailscale

**Use a Tailscale exit node for Pi without changing system routes.** Share a login and exit across Pi processes, but choose which processes use them. Requires Linux x86-64 and an approved exit node.

```sh
pi install npm:@euoao/pi-tailscale
```

Open `/ts` in Pi. Install the separate network core, sign in, choose an exit node, then enable **Route this Pi**. Routing starts off in every new process.

[Tailscale setup and troubleshooting](./packages/pi-tailscale/README.md) · [npm](https://www.npmjs.com/package/@euoao/pi-tailscale)

## Update or remove

| Extension | Update | Remove |
| --- | --- | --- |
| Command Browser | `pi update npm:@euoao/pi-command-browser` | `pi remove npm:@euoao/pi-command-browser` |
| Tailscale | `pi update npm:@euoao/pi-tailscale` | `pi remove npm:@euoao/pi-tailscale` |

The Tailscale core updates separately via `/ts core`. To revoke the shared login, run `/ts logout` **before** removing the extension.

[Report an issue](https://github.com/Euoao/pi-extensions/issues) · [Development and releases](./CONTRIBUTING.md) · [MIT license](./LICENSE)
