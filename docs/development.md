# Development

The root package owns dependencies and scripts for the unified extension. Node.js runs the build script; pnpm manages JavaScript dependencies and the lockfile. Supported Node.js versions are 22.12 through 22.x, 24.x, and 26 or newer.

## Setup and commands

- Run `npm install --global pnpm@12.21.0` to install the pinned pnpm CLI, then `pnpm install`.
- `pnpm run check` runs TypeScript 7.1 typechecking with `tsrs` and the unit test project.
- `pnpm run typecheck` runs `tsrs --noEmit` using the strict options in [tsconfig.json](../tsconfig.json).
- `make lint` runs that independent typecheck and `pnpm run lint`, which checks TypeScript unsafe arguments through Oxlint and the matching tsrs-lint provider.
- `pnpm run test` runs unit tests.
- `pnpm run test:browser` runs the Onefile Playwright browser tests. `pnpm run test:browser:right-click` runs the Vitest browser test for user-select restoration. `TANSU_BIN=/path/to/tansu pnpm run test:browser:tansu` runs the installed suite against a real Tansu server.
- `pnpm run build` builds development bundles; `pnpm run dist` builds production bundles. Both typecheck first.
- `pnpm run assets:check` fails when the embedded runtime snapshot in `lib/generated/assets.ts` differs from a production build.
- `pnpm run dev` watches extension source files and rebuilds the suite.
- `pnpm run icons` rasterizes each `src/icons/icon.svg` into 16, 32, 48, and 128 pixel PNGs. Edit the SVG and rerun it after changing an icon.
- `make install` builds production bundles, then loads (or reloads, if already loaded from `dist/extension-suite`) the suite into the browser answering on CDP at `http://127.0.0.1:9222` via `Extensions.loadUnpacked` — no manual extensions-page clicks. Override the endpoint with `DL_CDP_URL`. When no browser answers there, it prints the manual Load unpacked steps instead.

Vite writes development and production bundles to separate generated trees. Load `build/extension-suite` or `dist/extension-suite` as an unpacked extension.

## Project structure and bundle boundaries

Each `extension-*/` directory is a feature package with its own source and package-local tests. [extension-suite](../extension-suite) is the composition root: it owns the single manifest, service worker, popup, options page, icons, and the per-tab action status. Feature packages expose background handlers and `manifest.fragment.ts` files; they do not register global Chrome listeners themselves.

[lib](../lib) holds the helpers shared by feature packages and the suite: DOM/status helpers for extension pages and the generation guard that keeps delayed action-state reverts from clearing newer work. Domain logic stays in its feature package.

[vite.config.ts](../vite.config.ts) defines the suite entry points; [the build script](../scripts/build-extensions.mjs) bundles them, copies static assets, and writes the composed manifest. One output folder contains one ES service worker, the ES popup and options bundles, feature pages, and classic injected scripts under `inject/<feature>/`.

The service worker is emitted as an ES module. Scripts injected with `chrome.scripting.executeScript()` are emitted as classic scripts, so keep their formats separate. The UI uses browser DOM APIs directly; Effect and Schema handle extension I/O and boundary validation.

The toolchain pins live in [package.json](../package.json), including TypeScript 7.1 through `tsrs`, Vite 8, Effect 4, and Vitest 5. `tsrs` uses the strict options in [tsconfig.json](../tsconfig.json). Its native macOS build supports Apple silicon only, so typechecking is unavailable on Intel Macs.

## X archive filesystem storage

Run only one X archive writer per state directory. Record saves read and merge existing data before replacing it, and writes stage in a PID-suffixed temporary file before renaming it over the target. A missing archive starts empty; unreadable or malformed archive records fail instead of being replaced. Optional cache and scan-state reads treat missing, malformed, or unreadable files as absent.
