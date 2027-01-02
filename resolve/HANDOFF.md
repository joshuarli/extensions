# dl resolve — handoff for next session

## Goal

`dl resolve <ad-link>` resolves a Bypass.vip ad link (priority target:
speedy-links) with **AI solving the hCaptcha**, not a human. Free AI only:
`omp` + stencil (`muse-glimmer-1.5`). Helium CDP (`http://127.0.0.1:9222`)
is the first-class backend; Hydrogen/Linux is out of scope.

## Status

Working end-to-end except the challenge is not yet solved reliably.
Last live attempt: vision loop runs, clicks register (a correct click
advances the round — proven manually), but the model picks wrong cells
often enough that `hcaptcha.execute` expires (~120s) before a solve.

## What exists

- `resolve/` — XSH package: `main.xsh`, `command.xsh`, `client.xsh`,
  `browser.xsh`, `backend.xsh`, `control.xsh`, `vision.xsh`, `README.md`,
  replay fixtures + 8 passing tests (`cd resolve && xsht test .`).
- Wired into `cli/main.xsh` (`resolve` in `NATIVE`) and `cli/tests/dispatch.xsh`.
- `shadowdriver` (sibling repo, separate commit): `CrawlerTab::screenshot_clip`,
  `CrawlerTab::click` (mouseMoved → press → 120ms hold → release), and
  `shadowdriver-tab` ops `reveal`, `screenshot` (with `x`/`y`/`width`/`height`
  clip), `click`, plus `--visible` flag. Rebuilt at
  `~/.local/bin/shadowdriver-tab` from `../shadowdriver/target/debug`.

## Architecture (verified facts)

- Bypass.vip free path: invisible hCaptcha → `POST api.bypass.vip/bypass`
  → result popup. The hidden-tab `show` pattern does NOT work: hCaptcha
  tokens are per page instance; the human/AI must act in the submitting
  tab. So the tab is opened `--visible` and the driver stays attached.
- Screenshot → stencil via `omp -p --model slow --thinking high
  --output-schema` → `{x, y}` in crop space → `Input.dispatchMouseEvent`
  click. Crop is the challenge frame at 2× (`Page.captureScreenshot`
  clip with `scale: 2.0`), so the model divides by 2 and the loop
  offsets by the frame origin.
- Grid challenges: `vision.locate` (identify-first prompt, tried-exclusion
  loop, re-screenshot each iteration). Memory challenges ("click the
  island the animal never visited"): `solve_memory` enumerates islands,
  watches `animal_at` frames, clicks the unvisited island.
- `execute` expires ~120s. Vision calls take 8–90s. The `ask` helper
  retries once; `solve_once` tolerates locate errors by re-screenshotting.

## Difficulties (do not re-litigate)

- The model abstains (`[]`) or picks wrong cells on relational prompts
  ("fits inside a tureen"). Mitigations tried: crop at 2×, identify-first
  prompts, semantic hints, tried-exclusion, re-screenshot. Accuracy is
  still ~50% per round. The last live run picked the ring correctly
  (proven) but earlier rounds failed.
- `omp` intermittently refuses `@file` attachments ("no file-read tool").
  Dropping `--no-tools` fixed most refusals; retry-once remains.
- Truncated speedy-links URLs (no `data`/`puid`) fail fast with the API
  error — only the full URL is a meaningful test.
- The real speedy-links URL must never appear in fixtures or commits.
  Fixtures use `https://speedy-links.example/s?abc123`.
- `cli/tests/pin.xsh` fails pre-existing (`env-missing`) — unrelated.

## Next steps

1. Run `dl resolve` live with `RESOLVE_DEBUG=/tmp/debug.png` and watch
   `locate ->` lines; the model should now be `slow` + high thinking
   (switched at the end of the last session, untested live).
2. If still failing: switch `locate` to a two-pass approach — first ask
   the model to *describe* each cell, then pick from the description
   (the describe-then-pick prompt timed out once; keep `--thinking high`
   but cap at 60s).
3. Verify: `cd resolve && xsht test .` and `cd cli && xsht test .`
   (expect only the pre-existing `pin.xsh` failure). Commit both repos.
