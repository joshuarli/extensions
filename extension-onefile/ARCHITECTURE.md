# Architecture

One job: **Save page** in the suite popup saves the active tab as a universal self-extracting ZIP. Fixed capture policy, no preferences, no background work.

## Modules

- `src/background.ts` exports `createOnefileBackground`, which wires the suite worker to the pipeline with real Chrome dependencies and an in-flight map keyed by tab id.
- `onefile-core/src/workflow.ts` is the Effect pipeline: guard overlap, set badge, run capture, fetch resources at concurrency 6, walk the archived scripts' module graph (static imports, dynamic `import()`, `new URL(...)` specifiers; same-origin only; 256-module cap) fetching each module at its origin path, assemble, download, set the final action state. Every failure maps to a tagged error and an action title; the guard always releases via `Effect.ensuring`.
- `onefile-core/src/inject/capture.ts` is the classic content script. It clones the document with a node map, inlines same-origin stylesheets (with recursive `@import`), absolutizes and tokenizes resource URLs (fragment-only references stay verbatim), keeps same-origin `<script src>` elements and records them as resources, drops `<noscript>` (archives always have scripting enabled), serializes open shadow roots as declarative templates, inlines adopted stylesheets, keeps canvases as canvases, recurses into same-origin frames, and records everything it cannot reach as `unresolved`.
- `onefile-core/src/polyglot.ts` plus `onefile-core/src/zip.ts`, `onefile-core/src/base64.ts`, and `onefile-core/src/crc32.ts` build the file: page HTML with loader and index slots, then the ZIP (stored or deflated entries) at file-absolute offsets inside the first parse-safe wrapper (`<!--`, `script`, `style`, `noframes`, `noembed`, `iframe`). `buildInlinePolyglot` produces the opt-in portable layout, where the same ZIP is base64 after the page instead of wrapped inside it.
- `onefile/onefile_archive.xsh` reverses both layouts for `onefile explode` with `onefile-core/src/explode.ts` retained as an independent test reader: it slices the page markup, strips the loader, index, banner, and payload, and returns every archive entry for export at its path.
- `src/inject/loader.ts` is the classic viewer script. It reads its own bytes from the inline payload element when present, otherwise by XHR on the archive URL; with bytes it extracts resources to blob URLs and upgrades the page, and without them (clean `file://`) it shows the banner and placeholders. The saved page's own scripts are archived at their origin paths and re-run on open; the loader is the only viewer script.
- `src/offscreen.ts` runs in the suite's offscreen document and turns the finished archive bytes into a blob URL for `chrome.downloads.download`. MV3 service workers do not expose `URL.createObjectURL`.
- `onefile-core/src/filename.ts` builds `Title (YYYY-MM-DD HH-MM-SS).u.zip.html`, stable `resources/<index>.<ext>` names for images, fonts, and imported stylesheets, and origin-path names (`startup.js`, `vendor/...`) for scripts.
- `onefile-core/src/fetch-resource.ts` fetches one resource with timeout, one retry, and a size cap; `onefile-core/src/downloads.ts` downloads archives through the blob URL supplied by the offscreen document.
- `onefile-core/src/message-contract.ts` validates the capture payload at the boundary; `onefile-core/src/errors.ts` carries kinds the caller can act on; `onefile-core/src/policy.ts` holds the fixed numbers.

## Data flow

Popup **Save page** → suite worker → `executeScript` returns the payload → Schema decode → parallel resource fetch → module-graph walk (scripts) → token replacement (index-stable) → `buildPolyglot` → offscreen blob URL → `downloads.download` → badge and title update with revert timer.

Cross-tab saves never mix results (in-flight map per tab id); same-tab clicks never overlap (second click gets an "already saving" state); partial fetches never masquerade as success (degraded badge plus `unresolved` list).

## Decisions

The HTML prefix is the saved page itself, so the archive renders natively even where byte access is blocked. Binary resources stay stored ZIP entries and text entries are deflated when that is smaller; only the small viewer and metadata ride in the prefix. Each entry carries a CRC32 of its uncompressed bytes, so `unzip -t` passes and any entry can be sliced out with `prefixLength` from `metadata.json`. Wrapper choice mirrors the upstream oracle minus the rendering wrappers, because this loader never reads page text. Native `fetch` is always called bound (`globalThis.fetch`) since strict-mode bundles throw `Illegal invocation` otherwise. Archive downloads go through an offscreen document because a service worker cannot create the blob URL directly; the offscreen document revokes the URL after the download starts.
