# Development

The root package owns dependencies and scripts for the unified extension. Node.js runs the build script; pnpm manages JavaScript dependencies and the lockfile. Supported Node.js versions are 22.12 through 22.x, 24.x, and 26 or newer.

## Setup and commands

- Run `npm install --global pnpm@12.21.0` to install the pinned pnpm CLI, then `pnpm install`.
- `pnpm run check` runs TypeScript 7.1 typechecking with `tsrs` and the unit test project.
- `pnpm run typecheck` runs `tsrs --noEmit` using the strict options in [tsconfig.json](../tsconfig.json).
- `bootstrap/buildlib-tasks scripts/tasks.xsh run lint` runs that independent typecheck and `pnpm run lint`, which checks TypeScript unsafe arguments through Oxlint and the matching tsrs-lint provider.
- `pnpm run test` runs unit tests.
- `pnpm run test:browser` runs the Onefile Playwright browser tests. `pnpm run test:browser:chatgpt` runs the ChatGPT organizer in the installed suite. `pnpm run test:browser:right-click` runs the Vitest browser test for user-select restoration. `TANSU_BIN=/path/to/tansu pnpm run test:browser:tansu` runs the installed suite against a real Tansu server.
- `pnpm run build` builds development bundles; `pnpm run dist` builds production bundles. Both typecheck first.
- `pnpm run assets:check` fails when the embedded runtime snapshot in `lib/generated/assets.ts` differs from a production build.
- `pnpm run dev` watches extension source files and rebuilds the suite.
- `pnpm run icons` uses `scripts/render-icons.xsh` to select icons and write PNGs. Its Playwright adapter rasterizes each `src/icons/icon.svg` into 16, 32, 48, and 128 pixel PNGs. Edit the SVG and rerun it after changing an icon.
- `bootstrap/buildlib-tasks scripts/tasks.xsh run install` builds production bundles, then runs `scripts/install-extension.xsh`. Its Playwright adapter loads (or reloads, if already loaded from `dist/extension-suite`) the suite into the browser answering on CDP at `http://127.0.0.1:9222` via `Extensions.loadUnpacked` — no manual extensions-page clicks. Override the endpoint with `DL_CDP_URL`. When no browser answers there, it prints the manual Load unpacked steps instead.

Vite writes development and production bundles to separate generated trees. Load `build/extension-suite` or `dist/extension-suite` as an unpacked extension.

### Chromium on macOS

Build both bundles before running the whole browser suite. The Onefile hardening
fixtures read `build/`, and installed extension tests read `dist/`. If Chromium
reports `Target crashed` on the 3,000-level DOM fixture, run the suite in a
subshell with a 32 MiB stack. With the default 8 MiB stack on Apple Silicon,
even reading the bare fixture's layout can crash the renderer before injection.
The subshell leaves the parent shell's limit unchanged.

```sh
pnpm run build && pnpm run dist
(ulimit -s 32768 && pnpm run test:browser)
```

## Project structure and bundle boundaries

Each `extension-*/` directory is a feature package with its own source and package-local tests. [extension-suite](../extension-suite) is the composition root: it owns the single manifest, service worker, popup, options page, icons, and the per-tab action status. Feature packages expose background handlers and `manifest.fragment.ts` files; they do not register global Chrome listeners themselves.

[lib](../lib) holds the helpers shared by feature packages and the suite: DOM/status helpers for extension pages and the generation guard that keeps delayed action-state reverts from clearing newer work. Domain logic stays in its feature package.

[vite.config.ts](../vite.config.ts) defines the suite entry points; [the build script](../scripts/build-extensions.mjs) bundles them, copies static assets, and writes the composed manifest. One output folder contains one ES service worker, the ES popup and options bundles, feature pages, and classic injected scripts under `inject/<feature>/`.

The service worker is emitted as an ES module. Scripts injected with `chrome.scripting.executeScript()` are emitted as classic scripts, so keep their formats separate. The UI uses browser DOM APIs directly; Effect and Schema handle extension I/O and boundary validation.

The toolchain pins live in [package.json](../package.json), including TypeScript 7.1 through `tsrs`, Vite 8, Effect 4, and Vitest 5. `tsrs` uses the strict options in [tsconfig.json](../tsconfig.json). Its native macOS build supports Apple silicon only, so typechecking is unavailable on Intel Macs.

## Popup model

The suite imports a checked-in ES module so building the extension needs no
Rust checkout. To reproduce it, build the [XSH compiler at 056ee7b86](https://github.com/laputa-systems/xsh/commit/056ee7b86c47ca36b97040cc1e15febae1dbd6a8)
in its own checkout with
`cargo build --locked --release --features checked-browser --example checked-browser`.
Set `COMPILER` to the absolute path of `target/release/examples/checked-browser`.
The compiler requires a fresh output path. From this checkout run

```sh
mkdir -p .work/tmp
out=$(mktemp -d .work/tmp/popup.XXXXXXXX)
"$COMPILER" --module extension-suite/src/popup_model.xsh "$out/popup.js" &&
  cmp "$out/popup.js" extension-suite/src/popup-model.generated.js
```

When the model changes, review and copy the emitted module, update its
declarations if the exports changed, and run `pnpm run dist` to refresh the
embedded assets. The native suite compares the XSH functions, compiled
module and original TypeScript rules on the same inputs. Run
`pnpm run test:browser extension-runtime.spec.ts installed-x-profile.spec.ts`
to check the installed popup and worker.

## Releases

Push a `vX.Y.Z` tag to publish a release. [release.yml](../.github/workflows/release.yml) stamps the version and commit into `extension-suite/src/identity.ts` with `scripts/release.xsh`, runs `bootstrap/buildlib-tasks scripts/tasks.xsh run dist`, and uploads `extension-suite-<tag>.zip` with its SHA-256 to GitHub Releases. The workflow does not run tests, so tag a commit whose `ci` run passed. Every release stays downloadable. To roll back, load the folder from an earlier zip; the pinned manifest key keeps the extension ID and its storage.

## Archive storage

X bookmarks and likes are SQLite databases, one per account and collection. Each page merges into existing rows in one transaction under a lock file. Legacy `bookmarks.json`, `likes.json`, and `folders.json` are imported on first open and renamed with a `.migrated` suffix; a malformed legacy file fails the import and changes nothing. An unreadable scan state restarts the scan and keeps the saved posts. JSON caches such as the captured credentials are written to a PID-suffixed temporary file and renamed, and a missing or malformed cache reads as absent.

Three alternatives were considered and rejected:

- A content-addressed blob store shared by all archives. No measured saving justified managing its lifecycle; Instagram and X deduplicate media inside each archive with hard links.
- Custom binary formats. SQLite covers the queries.
- A database behind Onefile, Hacker News, or YouTube output. Those files must open offline without a server.
