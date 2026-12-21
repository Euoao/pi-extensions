# pi-extensions

**English** · [简体中文](./README.zh-CN.md)

## [Pi](https://pi.dev/) extensions

| Package | Entry point | What it does |
| --- | --- | --- |
| [pi-command-browser](./packages/pi-command-browser/README.md) | `/commands` | Browse slash commands by plugin, search their descriptions, and optionally translate them with a model you choose. |

## Quick start

With `git` and `pi` on your `PATH`, run these commands in a terminal:

```sh
git clone https://github.com/Euoao/pi-extensions.git
cd pi-extensions
pi install "$PWD/packages/pi-command-browser"
pi list
```

In an existing Pi session, run `/reload`, then `/commands`. If you just started Pi, go straight to `/commands`.

> Install the **package directory**, not the repository root. Pi loads the files from your checkout, so keep it in place. The root is a private npm workspace, not a Pi package.

### Try it without installing

From the repository root, start a temporary Pi session with the extension loaded:

```sh
pi -e ./packages/pi-command-browser
```

This does not add the package to your Pi settings. Skip this step if you already installed it.

### Update or remove

Run these from the repository root, then use `/reload` in any open Pi session.

| Action | Terminal command |
| --- | --- |
| Update the checkout | `git pull --ff-only` |
| Remove the local package from Pi | `pi remove "$PWD/packages/pi-command-browser"` |

To move the checkout, remove the old package reference first, then install from the new path. Removing a local package does not delete its source files.

## Development

Tested with Node.js 24, npm 11, and Pi 1.10.0. `pi-command-browser` runs directly from TypeScript. No build step or `npm install` is required for its current tests.

```sh
npm test                              # All workspaces with a test script
npm test -w pi-command-browser               # One package
npm pack -w pi-command-browser --dry-run     # Inspect the files that would ship
```

To add an extension, create `packages/<name>/` with its own `package.json`, README, source, and tests. Declare the entry point in `pi.extensions`, list the files to ship in `files`, and put Pi-provided modules in `peerDependencies`. See the [pi-command-browser manifest](./packages/pi-command-browser/package.json) for a working example.

### Release one package

Verify the npm package name, ownership, license, and target registry before publishing. Bump only the package's `version`, run its tests, and inspect the dry run. To publish that workspace alone:

```sh
npm publish -w pi-command-browser --access public
```

Use package-specific Git tags such as `pi-command-browser@0.1.0` so other extensions can ship independently.
