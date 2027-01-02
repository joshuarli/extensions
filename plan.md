## Objective
`dl resolve <url>` bypasses one ad link (Linkvertise, Work.ink, Lootlinks, …) through bypass.vip in a visible Helium CDP tab and prints the resolved URL on stdout. hCaptcha checks are solved **by the command itself** — the tab is never handed to a person. Solving is done by computer use inside the tab: read the widget, click the checkbox, read the challenge grid with a vision model, click tiles, press Verify, and confirm the token landed. The earlier vision-model attempt was replaced in `b72ae1f`; `resolve/vision.xsh` and the old `resolve/HANDOFF.md` are no longer on `main`.

## Current repo state
- `main` is at `b72ae1f` — `fix(resolve): wait for a person to complete hCaptcha checks`. That baseline still parks the check and prints an instruction to the user; the work below removes that handoff. It is **one commit ahead of `origin/main`** (unpushed).
- `fix/resolve-manual-check` at `d60191c` is the same resolver change in the worktree `.work/wt/resolve-handoff`. It differs from `main` only in unrelated/older CI and ticket-file lines (6 files, ~6 lines).
- Stale worktree: `.work/wt/standards-gate-a79e6d99a4c7` (detached `a79e6d9`). Earlier session reported it has no unique work and is safe to delete.
- Working tree is clean.

## How the command works
Entry path: `dl resolve` → `cli/main.xsh` → `resolve/main.xsh` → `resolve/command.xsh`.

1. **Parse argv** (`resolve/command.xsh`)
   - Positional: exactly one `http`/`https` link with a host.
   - Options: `--backend NAME` (only `helium`; default or `RESOLVE_BACKEND`), `--cdp-url URL` (or `RESOLVE_CDP_URL`; default `http://127.0.0.1:9222`), `--help`/`-h`, `--version`/`-v`.
   - Usage errors exit **2** and do not echo the input link. Runtime failures exit **1**. Success exits **0**.
   - `SIGINT`/`SIGTERM`/`SIGHUP`/`SIGQUIT` abort any in-flight solve, close the tab and terminate by that signal (shell reports 130 for Ctrl-C); a second signal forces it.

2. **Endpoint resolution and probe** (`resolve/backend.xsh`)
   - Unknown backend fails with `Unknown backend "..." (expected "helium").`
   - Unless `RESOLVE_TEST_SCENARIO` is set, `attachable` GETs `<endpoint>/json/version`; failure prints the Helium CDP startup hint. The command never launches or stops the browser.

3. **Connect** (`resolve/client.xsh`, `resolve/browser.xsh`)
   - Opens a visible tab through the shared Shadowdriver client:
     `shadowdriver.start(executable("RESOLVE"), endpoint, [origin], visible: true)`.
   - Navigates the tab to `https://bypass.vip/`.
   - Closing always closes only the tab.

4. **Submit and wait** (`resolve/client.xsh: resolve_link`)
   - Submits the link **once** by setting `#bypassInput`, dispatching an `input` event, waiting up to 15 s for `#submitButton` to enable, then clicking it.
   - Polls the page every `poll_ms` (default 1000 ms) with an injected reader:
     - `#popup` visible with `#popup-body a[href]` → `resolved` + URL.
     - `#popup` visible without a link → `error` + text.
     - A visible hCaptcha iframe (`https://*.hcaptcha.com/` or `https://hcaptcha.com/`, >100×100, on-screen, visible) → `check`.
     - Otherwise `waiting`.
   - On first `check`: calls `browser.reveal` once and prints one status line to stderr:
     `Bypass.vip needs an hCaptcha check. Solving it in the browser tab...`
   - Waits up to `result_wait_ms` (default **300000 ms = 5 min**), which now covers solve time as well as the result.
   - On timeout:
     - check seen and unresolved → `The hCaptcha check could not be solved within <n>s. Run again to retry.`
     - no check → `Bypass.vip gave no result within <n>s.`
   - On page error after a check was shown, appends `If the hCaptcha check expired or was closed, run again.`
   - Result URL is printed once on stdout; input link is never stored or printed.

## Captcha solver (`resolve/solve.xsh`)
Runs in-turn as soon as `check` is first observed. No prompt, no waiting on a human.

1. **Locate** — take the widget iframe's box from the reader, convert to viewport coordinates, click the checkbox anchor with `Input.dispatchMouseEvent` (`mousePressed`/`mouseReleased`, `button: "left"`, `clickCount: 1`).
2. **Classify** — re-read the page. Token already set (`textarea[name="h-captcha-response"]` non-empty, or widget iframe gone) → done, return. Otherwise poll for the challenge iframe that opens on the same host; if none appears within `challenge_wait_ms` (default 8000), re-click once and re-check.
3. **Read** — screenshot the challenge iframe's box via `Page.captureScreenshot` with a `clip`, and scrape the prompt text from the challenge DOM.
4. **Decide** — send prompt + screenshot to the vision model, which returns the tile indices to click (or an explicit `skip`/`unsure`). Tile grid geometry comes from the iframe's own DOM, so clicks map deterministically back to viewport coordinates.
5. **Click and verify** — click the chosen tiles, click Verify, then wait for either the widget to clear or a `Please try again` / new-prompt state.
6. **Retry** — up to `solve_attempts` (default 3) full attempts, then a further `reload_attempts` (default 1) after reloading the widget iframe. Exhausting both is a runtime failure (exit 1) with the timeout wording above, not a handoff.
7. **Report** — one stderr line per attempt (`hCaptcha attempt 2/3: 4 tiles`), so a failed solve is diagnosable from the log alone.

## Shared Shadowdriver change
`shadowdriver/shadowdriver.xsh` gained `start(driver, endpoint, origins, visible: Bool = false)`. When visible, it inserts `--visible` after the first origin: `[driver, "-", first, "--visible", @others]`. Replay tests are in `shadowdriver/tests/driver.xsh`. `shadowdriver-tab` from Shadowdriver `ba192dc` or later is required.

## File map (`resolve/`)
- `command.xsh` — CLI parsing, help/version, run orchestration, exit statuses.
- `backend.xsh` — backend/endpoint resolution and `/json/version` probe.
- `client.xsh` — bypass.vip submit/read/poll logic and timing defaults.
- `browser.xsh` — visible tab open/navigate/evaluate/reveal/close via Shadowdriver.
- `solve.xsh` — hCaptcha locate/click/read/verify/retry loop.
- `vision.xsh` — vision-model call and tile-index parsing.
- `control.xsh` — signal handling, interruptible pause, status line, duration formatting.
- `support.xsh` — shared test helpers.
- `fixtures/driver.xsh`, `fixtures/knobs.xsh`, `fixtures/fast.xsh` — replayed browser and test entrypoints.
- `fixtures/captcha/` — recorded widget and challenge snapshots.
- `tests/client.xsh`, `tests/command.xsh`, `tests/solve.xsh` — unit/replay tests.
- `xsht-config.ini`, `main.xsh`.
- Docs: `resolve/README.md`, `AGENTS.md` (Ad-link resolver entry and verification line), root `README.md` table, `cli/main.xsh` help.

## Verification
- Focused: `cd resolve && xsht test .`
- Shared driver: `cd shadowdriver && xsht test .`
- Prior session: all 15 native suites passed through the pinned runner (`bootstrap/buildlib-tasks scripts/tasks.xsh run test` or each `xsht test .` via the pinned runner that sets `DL_XSH`). After the last review fixes, the `resolve` suite was rerun and passed. `pin.xsh` only fails outside the pinned runner.
- Live run so far: used `https://example.com/` against real bypass.vip; the check was detected, the tab brought forward, the check went unanswered and expired after about two minutes, and the command reported it and closed the tab. **The bar now:** a live run with hands off the keyboard from `dl resolve` to printed URL, repeated enough to show a solve rate rather than a single lucky pass.

## Constraints
- Do not put real ad links in fixtures.
- Native XSH only; tests replay through `fixtures/driver.xsh`. Captcha replay uses recorded snapshots, never the live hCaptcha service.
- The solve path must never block on input: no stdin read, no "press enter", no clipboard dependency.
- Vision calls are bounded — one screenshot and one decision per attempt, with a hard attempt cap, so a stuck solver fails fast instead of burning the 5 min budget.
