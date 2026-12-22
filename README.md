# pi-extensions

**English** · [简体中文](./README.zh-CN.md)

## [Pi](https://pi.dev/) extensions

| Package | Entry point | What it does |
| --- | --- | --- |
| [@euoao/pi-command-browser](./packages/pi-command-browser/README.md) | `/commands`, `/commands-settings` | Browse slash commands by plugin, expand subcommands and argument suggestions, and search or translate descriptions. |
| [@euoao/pi-tailscale](./packages/pi-tailscale/README.md) | `/ts` | Share one Tailscale exit across Pi processes and enable routing per process (Linux x64). |

## Quick start

For **pi-tailscale**, follow the [local build and setup instructions](./packages/pi-tailscale/README.md#try-it-locally).

For **pi-command-browser**, install from [npm](https://www.npmjs.com/package/@euoao/pi-command-browser) without cloning the repository:

```sh
pi install npm:@euoao/pi-command-browser
```

In an existing Pi session, run `/reload`, then `/commands`. If you just started Pi, go straight to `/commands`.

| Action | Terminal command |
| --- | --- |
| Try once without changing Pi settings | `pi -e npm:@euoao/pi-command-browser` |
| Update | `pi update npm:@euoao/pi-command-browser` |
| Remove | `pi remove npm:@euoao/pi-command-browser` |

### Install from source for development

To edit the source, install the local package instead. Do not install both the npm and local versions.

```sh
git clone https://github.com/Euoao/pi-extensions.git
cd pi-extensions
pi install "$PWD/packages/pi-command-browser"
```

Pi loads the package subdirectory directly, so keep the checkout in place. Run these commands from the repository root, then use `/reload` in any open Pi session.

| Action | Terminal command |
| --- | --- |
| Update the checkout | `git pull --ff-only` |
| Remove the local package from Pi | `pi remove "$PWD/packages/pi-command-browser"` |

To move the checkout, remove the old package reference first, then install from the new path. Removing a local package does not delete its source files.

## Development

Tested with Node.js 24, npm 11, and Pi 1.10.0. `pi-command-browser` runs directly from TypeScript. No build step or `npm install` is required for its current tests.

```sh
npm install -w @euoao/pi-tailscale --include=dev --legacy-peer-deps --no-package-lock  # Once, for runtime builds and tests
npm test                                        # Builds the standalone runtime and tests both workspaces
npm test -w @euoao/pi-command-browser            # One package
npm pack -w @euoao/pi-command-browser --dry-run  # Inspect the files that would ship
```

To add an extension, create `packages/<name>/` with its own `package.json`, README, source, and tests. Declare the entry point in `pi.extensions`, list the files to ship in `files`, and put Pi-provided modules in `peerDependencies`. See the [pi-command-browser manifest](./packages/pi-command-browser/package.json) for a working example.
