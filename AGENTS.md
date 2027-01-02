# Repository guide

This repository builds one Chromium Manifest V3 extension from seven feature packages with shared TypeScript and Vite tooling.

Open work goes in `work/tickets/` as `EXT-N` typed tickets.

## Commands

`bootstrap/buildlib-tasks scripts/tasks.xsh run clean` removes this checkout’s build output in `./build` and `./dist`. It refuses symlinks and ordinary files at those paths.

- Install the pinned pnpm CLI with Node.js: `npm install --global pnpm@12.21.0`
- Install dependencies: `pnpm install`
- Check types and unit tests: `pnpm run check`
- Build development or production bundles: `pnpm run build` or `pnpm run dist`; `pnpm run dist` also regenerates the embedded runtime assets in `lib/generated/assets.ts`
- Install into a running browser: `bootstrap/buildlib-tasks scripts/tasks.xsh run install` builds `dist` and loads/reloads the suite over CDP at `http://127.0.0.1:9222` (`DL_CDP_URL` overrides); with no CDP browser it prints the manual Load unpacked steps
- Save a link: `./dl <url> [options]` picks the command (`cli/route.xsh`)
- Run a CLI: `./dl <x|onefile|youtube|chatgpt|ig|letterboxd|oedo|hn|resolve|apple-notes> [args...]`; X discovery is `./dl x discover [args...]`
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
- YouTube video, audio and playlist downloads (XSH; Node only for JavaScript challenges): [youtube/README.md](youtube/README.md)
- YouTube transcript domain and [native CLI](youtube/main.xsh): [youtube-transcript-core](youtube-transcript-core/README.md), [youtube-transcript-cli](youtube-transcript-cli/README.md)
- Shared Tansu client, connection schema and Markdown: [tansu-core](tansu-core/src); Tansu import (pages and videos to notes): [extension-tansu/README.md](extension-tansu/README.md)
- Apple Notes import into Tansu (macOS CLI): [apple-notes-cli/README.md](apple-notes-cli/README.md)
- X thread and profile downloads (suite feature) and credential capture for the CLI: [extension-x-archive/README.md](extension-x-archive/README.md)
- Onefile terminal CLI: [onefile-cli/README.md](onefile-cli/README.md)
- Onefile domain core: [onefile-core/README.md](onefile-core/README.md)
- Onefile save and format: [extension-onefile/README.md](extension-onefile/README.md), [extension-onefile/ARCHITECTURE.md](extension-onefile/ARCHITECTURE.md), [extension-onefile/FORMAT.md](extension-onefile/FORMAT.md)
- Hacker News thread archive (suite and CLI): [guide](extension-hackernews-archive/README.md)
- ChatGPT organizer (suite feature): [extension-chatgpt/README.md](extension-chatgpt/README.md)
- ChatGPT archive domain logic (extension-shared core): [chatgpt-archive-core](chatgpt-archive-core/src/schema.ts)
- ChatGPT archive CLI: [chatgpt/main.xsh](chatgpt/main.xsh)
- ChatGPT browser client: [chatgpt/client.xsh](chatgpt/client.xsh)
- Instagram archiver (XSH, driven through Shadowdriver), account and parking rules, tests: [instagram/README.md](instagram/README.md)
- Letterboxd film metadata archiver (XSH, driven through Shadowdriver), full-crawl hold, tests: [letterboxd/README.md](letterboxd/README.md)
- Ad-link resolver through bypass.vip, with a person completing any hCaptcha check: [resolve/README.md](resolve/README.md)
- Oedo Antique Market photo and vendor researcher (XSH, on the Instagram archiver's browser client): [oedo-researcher/README.md](oedo-researcher/README.md)
- X home-feed discovery: [x-discovery/main.xsh](x-discovery/main.xsh), [docs/x-discover/README.md](docs/x-discover/README.md)
- Browser endpoint choice and the shadowdriver-tab protocol, shared by every terminal tool that drives a tab: [shadowdriver/shadowdriver.xsh](shadowdriver/shadowdriver.xsh)
- XSH runtime for the terminal tools, one pinned revision for all: [xsh/run](xsh/run), `xsh/runtime.lock`; `DL_XSH` names another `xsh` binary
- X bookmarks, likes, following and followers from the terminal: [x-archive/main.xsh](x-archive/main.xsh), native browser client: [x-archive/browser.xsh](x-archive/browser.xsh)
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
- X GraphQL request and response handling: `x-archive-core/test/api.test.ts`, `parser.test.ts`, `merge.test.ts`, `collector.test.ts`; extension credential capture: `extension-x-archive/test/capture.test.ts`.
- X thread archive: conversation parsing, Markdown, page HTML and Onefile assembly in `x-archive-core/test/thread-archive.test.ts`; popup progress in `extension-x-archive/test/thread-progress.test.ts`. Reload capture, reply paging and opening the saved file from disk: `extension-onefile/test/browser/installed-x-thread.spec.ts` (needs `openssl`). Live X is not tested.
- X profile page: conversation order, reposts, pictures and escaping in `x-archive-core/test/profile-html.test.ts`; the popup button and its stop control: `extension-onefile/test/browser/installed-x-profile.spec.ts` (needs `openssl`).
- X CLI flags, backend selection, filesystem state, mixed batches and terminal summaries: `cd x-archive && xsht test .` (replayed Shadowdriver); archive rendering: `x-archive-core/test/render.test.ts`.
- Shared tab driver: `cd shadowdriver && xsht test .` covers replies, failures, deadlines and endpoint choice against a stand-in driver. Each tool's own suite replays it too, so run those after changing it.
- X profile archiver: `cd x-profile && xsht test .` runs the command against a replayed browser (also run in CI). `x-archive-core/test/profile-feeds.test.ts` and `x-profile/tests/model.xsh` hold the TypeScript and XSH decoders to one set of responses in `x-archive-core/test/fixtures/profile-feeds`; change both when either changes. The `./dl x` process boundary (arguments, exit status, Ctrl-C) is covered by `cli/test/x-routing-process.test.ts`.
- X exported JSON/media/HTML agreement and offline determinism: `x-archive-core/test/export-contract.test.ts`. Live X and YouTube endpoints remain unqualified; other tests use fixtures or mocks.
- YouTube downloads: `cd youtube && xsht test .` covers stream choice, challenge substitution, resume, naming and playlists against mocked responses and a stub FFmpeg. URL routing: `cli/tests/route.xsh`. Live YouTube and the real solver are not in CI.
- Hacker News archive: public item decoding, ranked graph traversal, safe offline HTML and embedded JSON in `hackernews-archive-core/test/`; native CLI and publication in `hn/tests/`, with the TypeScript reference in `hackernews-archive-cli/test/`.
- Instagram archive: `cd instagram && xsht test .` runs the command against a replayed browser, and one scan through real Chromium when `SHADOWDRIVER_CHROMIUM_BINARY` is set (not in CI). `cd oedo-researcher && xsht test .` does the same for Oedo without Chromium; `instagram/browser.xsh` serves both, so run both after changing it.
- Ad-link resolver: `cd resolve && xsht test .` runs the command against a replayed browser. Live bypass.vip and hCaptcha are not tested.
- ChatGPT archive: `cd chatgpt && xsht test .` covers paging, selection, timeframe, append-only resume, cross-day checkpointing, legacy import, media pointers and the replayed-driver download runner; node hashing in `chatgpt-archive-core/test/nodes.test.ts`.
- Performance workloads, entrypoint and budgets: [extension-onefile/PERFORMANCE.md](extension-onefile/PERFORMANCE.md); `bootstrap/buildlib-tasks scripts/tasks.xsh run bench-list`, `bootstrap/buildlib-tasks scripts/tasks.xsh run bench --tier=edit`, Change workloads and `--budget=BASE,CAND`; Full is manual only.
- ChatGPT organizer: `extension-chatgpt/test/{api,queue,storage,messages,model,security,safety}.test.ts`; installed-suite Chromium tests driving the real dashboard at `features/chatgpt/dashboard.html`: `extension-chatgpt/test/browser/extension-runtime.spec.ts` (`pnpm run test:browser:chatgpt`, run in CI). Invariants, regressions and release blockers: [extension-chatgpt/QUALIFICATION.md](extension-chatgpt/QUALIFICATION.md).
