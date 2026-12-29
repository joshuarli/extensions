# Repository guide

This repository builds one Chromium Manifest V3 extension from seven feature packages with shared TypeScript and Vite tooling.

The ticket queue, [TODO.md](TODO.md), holds current and deferred work; `todo list --json` is the resume point.

## Commands

`bootstrap/buildlib-tasks scripts/tasks.xsh run clean` removes this checkout’s build output in `./build` and `./dist`. It refuses symlinks and ordinary files at those paths.

- Install the pinned pnpm CLI with Node.js: `npm install --global pnpm@12.21.0`
- Install dependencies: `pnpm install`
- Check types and unit tests: `pnpm run check`
- Build development or production bundles: `pnpm run build` or `pnpm run dist`; `pnpm run dist` also regenerates the embedded runtime assets in `lib/generated/assets.ts`
- Install into a running browser: `bootstrap/buildlib-tasks scripts/tasks.xsh run install` builds `dist` and loads/reloads the suite over CDP at `http://127.0.0.1:9222` (`DL_CDP_URL` overrides); with no CDP browser it prints the manual Load unpacked steps
- Run a CLI: `./dl <x|onefile|youtube|chatgpt|ig|letterboxd|oedo|hn|apple-notes> [args...]`; X discovery is `./dl x discover [args...]`
- Run browser tests: `pnpm run test:browser`, `pnpm run test:browser:chatgpt`, `pnpm run test:browser:right-click`, or `TANSU_BIN=/path/to/tansu pnpm run test:browser:tansu`

## Invariants

- **Every extension in this repository MUST be included in `extension-suite`.** `extension-suite` is the only installable extension; separately installable `extension-*` packages and standalone extension builds are not allowed. Each `extension-*` package must contribute a `manifest.fragment.ts` composed by `extension-suite/src/manifest.ts`, expose background behavior to the suite service worker instead of registering global Chrome listeners, and surface its UI through the suite popup or options page. A new package is not done until it is in the suite.
- Service workers are ES modules; scripts injected into pages are classic bundles.
- Feature packages expose background handlers and manifest fragments; only the suite registers global Chrome listeners and owns the manifest, popup, and options page.
- Shared extension-page helpers and delayed action-state guards live in `lib/`; domain logic stays in its feature package.
- Production `*-core/src` and `lib` modules must not import CLI or extension packages. Compose CLI routes in `cli/src`; browser-only storage, permissions and UI stay in extension packages. The AST-based `cli/test/import-direction.test.ts` checks relative/absolute ESM imports, reexports and literal dynamic/type edges (not bare aliases, CommonJS, runtime-computed imports or cross-package integration tests).
- Keep extension UI in native TypeScript, DOM, and CSS.
- Use Effect 4 for extension I/O and typed failures; use Schema at network, storage, and message boundaries.
- Publish bounded in-memory text/bytes that replace an existing file through `lib/storage.ts` (`writeAtomicFile`), keeping the caller's creation mode. Streaming, no-overwrite, hardlink publication and whole-directory cache rebuilds (such as `lib/assets.ts`) have different contracts; don't replace them with this helper or reuse fixed staging names for bounded overwrite writers. This does not qualify concurrent cache rebuilds.
- Do not run pre-commit hooks.

## Topics

- Campaign roadmap: [docs/roadmap.md](docs/roadmap.md)
- Shared setup, builds, and tests: [docs/development.md](docs/development.md)
- X archive on a bctl appliance, proven and unproven conditions: [docs/EXT-1-bctl-qualification.md](docs/EXT-1-bctl-qualification.md)
- Suite composition, manifest, and worker: [extension-suite](extension-suite)
- Shared extension-page helpers: [lib](lib)
- Shared CLI shell for terminal CLIs: [lib/cli.ts](lib/cli.ts), [lib/progress.ts](lib/progress.ts)
- Allow Right-Click architecture: [docs/allow-right-click.md](docs/allow-right-click.md)
- YouTube user and message API: [extension-youtube-transcript/README.md](extension-youtube-transcript/README.md)
- YouTube transcript domain and [native CLI](youtube/main.xsh): [youtube-transcript-core](youtube-transcript-core/README.md), [youtube-transcript-cli](youtube-transcript-cli/README.md)
- Shared Tansu client, connection schema and Markdown: [tansu-core](tansu-core/src); Tansu import (pages and videos to notes): [extension-tansu/README.md](extension-tansu/README.md)
- Apple Notes import into Tansu (macOS CLI): [apple-notes-cli/README.md](apple-notes-cli/README.md)
- X thread and profile downloads (suite feature) and credential capture for the CLI: [extension-x-archive/README.md](extension-x-archive/README.md)
- Onefile terminal CLI: [onefile-cli/README.md](onefile-cli/README.md)
- Onefile domain core: [onefile-core/README.md](onefile-core/README.md)
- Onefile save and format: [extension-onefile/README.md](extension-onefile/README.md), [extension-onefile/ARCHITECTURE.md](extension-onefile/ARCHITECTURE.md), [extension-onefile/FORMAT.md](extension-onefile/FORMAT.md)
- Hacker News thread archive (suite and CLI): [guide](extension-hackernews-archive/README.md)
- ChatGPT organizer (suite feature): [extension-chatgpt/README.md](extension-chatgpt/README.md)
- ChatGPT archive domain logic: [chatgpt-archive-core/README.md](chatgpt-archive-core/README.md)
- ChatGPT archive CLI: [chatgpt-archive-cli/README.md](chatgpt-archive-cli/README.md)
- ChatGPT browser client and operation recipes: [chatgpt-client-core/README.md](chatgpt-client-core/README.md)
- Instagram archiver (XSH, driven through Shadowdriver), account and parking rules, tests: [instagram/README.md](instagram/README.md)
- Letterboxd film metadata archiver (XSH, driven through Shadowdriver), full-crawl hold, tests: [letterboxd/README.md](letterboxd/README.md)
- Oedo Antique Market photo and vendor researcher (XSH, on the Instagram archiver's browser client): [oedo-researcher/README.md](oedo-researcher/README.md)
- X home-feed discovery SDK: [x-discovery-core](x-discovery-core/src/index.ts), [x-discovery-cli/README.md](x-discovery-cli/README.md)
- XSH runtime for the terminal tools, one pinned revision for all: [xsh/run](xsh/run), `xsh/runtime.lock`; `DL_XSH` names another `xsh` binary
- Site-specific client boundary and operation recipes: [x-client-core](x-client-core/src/index.ts), [recipes](x-client-core/recipes)
- X bookmarks, likes, following and followers from the terminal: [x-archive-cli/README.md](x-archive-cli/README.md)
- X profile archiver (XSH, driven through Shadowdriver), completeness criteria: [x-profile/README.md](x-profile/README.md)
- Project-isolated X discovery and find ledgers: [docs/x-discover/README.md](docs/x-discover/README.md)

## Verification

- `bootstrap/buildlib-tasks scripts/tasks.xsh run test` typechecks and runs all Node Vitest tests; `bootstrap/buildlib-tasks scripts/tasks.xsh run lint` independently typechecks and runs type-aware Oxlint `no-unsafe-argument` over TypeScript.
- `bootstrap/buildlib-tasks scripts/tasks.xsh run test --maxWorkers=1` bounds Vitest workers; browser tests are separate (`pnpm run test:browser`).
- `bootstrap/buildlib-tasks scripts/tasks.xsh run coverage --maxWorkers=1` reports first-party Node line and branch coverage in `.work/coverage/`. It includes unimported source and has no threshold.
- Suite composition (every extension package contributes a fragment), manifest and bundle shape: `extension-allow-right-click/test/extension-contract.test.ts`; suite messages: `extension-suite/test/message-contract.test.ts`.
- Right-click page behavior: `extension-allow-right-click/test/user-select-restoration.browser.test.ts`. The installed Chromium CI job tests the real service worker and the right-click toggle in `extension-onefile/test/browser/extension-runtime.spec.ts`.
- YouTube messages: `extension-youtube-transcript/test/message-contract.test.ts`; HTTP and transcript parsing: `http.test.ts`, `transcript.test.ts` in that test directory.
- Tansu import: connection settings, client requests and the claim loop in `extension-tansu/test/imports.test.ts`; YouTube notes in `youtube-source.test.ts`; page notes and pictures in `page.test.ts` and `image-scanner.test.ts`; saving a page and a video from the installed suite to a real Tansu server in `test/browser/import.spec.ts` (`pnpm run test:browser:tansu`, not run in CI).
- Apple Notes import: HTML conversion, resume and problem reports, picture conversion (macOS with `cwebp` only) and flags in `apple-notes-cli/test/`. Reading the real Notes app is not tested.
- Onefile capture messages: `extension-onefile/test/message-contract.test.ts`; ZIP and HTML formats: `zip.test.ts`, `polyglot.test.ts`, `archive-integrity.test.ts`; Chromium capture: `test/browser/capture.spec.ts`.
- X GraphQL request and response handling: `x-archive-core/test/api.test.ts`, `parser.test.ts`, `merge.test.ts`, `collector.test.ts`, `debug.test.ts`; extension credential capture: `extension-x-archive/test/capture.test.ts`.
- X thread archive: conversation parsing, Markdown, page HTML and Onefile assembly in `x-archive-core/test/thread-archive.test.ts`; popup progress in `extension-x-archive/test/thread-progress.test.ts`. Reload capture, reply paging and opening the saved file from disk: `extension-onefile/test/browser/installed-x-thread.spec.ts` (needs `openssl`). Live X is not tested.
- X profile page: conversation order, reposts, pictures and escaping in `x-archive-core/test/profile-html.test.ts`; the popup button and its stop control: `extension-onefile/test/browser/installed-x-profile.spec.ts` (needs `openssl`).
- X CLI flags and exit codes: `x-archive-cli/test/args.test.ts`; backend selection: `x-archive-cli/test/backend.test.ts`; filesystem state: `fs-store.test.ts`; CDP extension hot-load and credential capture: `extension.test.ts`, `credential-capture.test.ts`; archive rendering: `x-archive-core/test/render.test.ts`.
- X profile archiver: `cd x-profile && xsht test .` runs the command against a replayed browser (also run in CI). `x-archive-core/test/profile-feeds.test.ts` and `x-profile/tests/model.xsh` hold the TypeScript and XSH decoders to one set of responses in `x-archive-core/test/fixtures/profile-feeds`; change both when either changes. `x-archive-cli/test/profile.test.ts` covers the process boundary: arguments, exit status and Ctrl-C.
- X exported JSON/media/HTML agreement and offline determinism: `x-archive-core/test/export-contract.test.ts`. Live X and YouTube endpoints remain unqualified; other tests use fixtures or mocks.
- Hacker News archive: public item decoding, ranked graph traversal, safe offline HTML and embedded JSON in `hackernews-archive-core/test/`; native CLI and publication in `hn/tests/`, with the TypeScript reference in `hackernews-archive-cli/test/`.
- Instagram archive: `cd instagram && xsht test .` runs the command against a replayed browser, and one scan through real Chromium when `SHADOWDRIVER_CHROMIUM_BINARY` is set (not in CI). `cd oedo-researcher && xsht test .` does the same for Oedo without Chromium; `instagram/browser.xsh` serves both, so run both after changing it.
- ChatGPT archive: paging, early-stop paging, checkpoint state, timeframe, media pointers and record hashing in `chatgpt-archive-core/test/`; CLI flags, selection, append-only resume, cross-day checkpointing, legacy import, cooperative interrupt and media size cap in `chatgpt-archive-cli/test/` (`parity.test.ts` for the last four). Client session guard, re-authentication, retry policy and recipe drift in `chatgpt-client-core/test/`. Interrupt controller and media size helpers are covered in `lib/test/`. `chatgpt-archive-cli/test/cdp-live.test.ts` drives the CLI through a real CDP endpoint against routed fixtures.
- Performance workloads, entrypoint and budgets: [extension-onefile/PERFORMANCE.md](extension-onefile/PERFORMANCE.md); `bootstrap/buildlib-tasks scripts/tasks.xsh run bench-list`, `bootstrap/buildlib-tasks scripts/tasks.xsh run bench --tier=edit`, Change workloads and `--budget=BASE,CAND`; Full is manual only.
- ChatGPT organizer: `extension-chatgpt/test/{api,queue,storage,messages,model,security,safety}.test.ts`; installed-suite Chromium tests driving the real dashboard at `features/chatgpt/dashboard.html`: `extension-chatgpt/test/browser/extension-runtime.spec.ts` (`pnpm run test:browser:chatgpt`, run in CI). Invariants, regressions and release blockers: [extension-chatgpt/QUALIFICATION.md](extension-chatgpt/QUALIFICATION.md).
