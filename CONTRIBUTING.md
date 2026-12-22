# Development and releases

## Local setup

Use Node.js 24, npm 11 and Pi. For Tailscale, use Linux x86-64 and Go 1.27.4 or automatic Go toolchain selection. Run commands from the repository root.

```sh
git clone https://github.com/Euoao/pi-extensions.git
cd pi-extensions
pi -e "$PWD/packages/pi-command-browser"
# Or, for Tailscale:
pi -e "$PWD/packages/pi-tailscale"
```

Do not load the npm and local copies together. For a persistent local install use `pi install <absolute-package-path>`. Keep the checkout in place; run `pi remove <absolute-package-path>` before moving it. Removal leaves local files, including `.runtime/`, intact. Run `/reload` after changes.

Each extension lives in `packages/<name>/` with its own manifest, user guides and tests. Declare `pi.extensions`, list published files in `files` and keep Pi-provided modules in `peerDependencies`.

## Build and test

```sh
npm test -w @euoao/pi-command-browser
npm install -w @euoao/pi-tailscale --include=dev --legacy-peer-deps --no-package-lock
npm test -w @euoao/pi-tailscale
(cd packages/pi-tailscale/helper && go test -race -count=1 ./...)
npm pack -w @euoao/pi-tailscale --dry-run
```

`npm test` runs both workspaces. The Command Browser overlay test needs its Pi peers. Tailscale tests build the runtime and exercise install, updates, busy clients, rollback and removal through Pi RPC. `TestPiExit` uses local control, DERP/STUN and mock HTTPS models. CLI-dependent Tailscale tests skip locally without Pi but are required in CI.

To build just the core, run `npm run build -w @euoao/pi-tailscale`. In Pi, install `packages/pi-tailscale/dist/pi-tailscale-runtime-linux-amd64.tar.gz` using `/ts core install <path>`. Close other clients first. For a pre-runtime helper, close all clients for 60 seconds so the old daemon exits.

## Release checklist

1. Confirm the package version, changelog and packed files. Merge the reviewed PR into `main`. Use the **merged commit** for all tags, not the feature branch tip.
2. For a new Tailscale core, verify the [Tailscale runtime workflow](https://github.com/Euoao/pi-extensions/actions/workflows/tailscale-runtime.yml) first. A branch run or **Run workflow** verifies only. The artifact is retained for seven days; unzip it once to get the archive and checksum. `/ts core check` only sees published releases.
3. Push `pi-tailscale-runtime-v<runtime-version>` matching `packages/pi-tailscale/runtime-version`. The workflow publishes the verified archive and checksum without rebuilding. Check the release asset digest and `/ts core check` before publishing a plugin that needs it. Stable core releases are discoverable even without the GitHub Latest badge.
4. Confirm npm publishing permissions for the **specific package** and `.github/workflows/publish.yml`. Push `<package-directory>@<version>` matching the package manifest to trigger the [npm workflow](https://github.com/Euoao/pi-extensions/actions/workflows/publish.yml). Never push release tags just to run tests.
5. Verify `npm view <package>@latest version`, install from npm in a fresh Pi profile, and check the entry command. For Tailscale, verify core installation and status separately.
