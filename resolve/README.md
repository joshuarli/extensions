# dl resolve

Bypass one ad link (Linkvertise, Work.ink, Lootlinks, …) through
[bypass.vip](https://bypass.vip) and print the resolved URL on stdout:

```sh
dl resolve <url> [options]
```

No API key, no Python, no extra browser framework. The free website path
is used: the link is submitted through bypass.vip's own form in a hidden
Shadowdriver tab attached to Helium over CDP (`http://127.0.0.1:9222` by
default), and the result is read from the site's result popup.

## Human hCaptcha handoff

The invisible hCaptcha executes inside the page. When it needs a human,
the page opens in a visible tab in front of you (`show`) and the run
waits — up to five minutes by default — polling the hidden tab until
the popup appears. The browser is user-owned: resolve never launches or
terminates it, and it never attempts the challenge itself. If the wait
ends first, the run fails and says to complete the check and run again.

## Options

- `--backend NAME` — `helium` (default). Anything else is rejected.
- `--cdp-url URL` — attach to this CDP endpoint instead (or
  `RESOLVE_CDP_URL`). The endpoint must answer `/json/version`; if
  nothing answers, the run fails before opening a tab.

Start Helium with CDP enabled first (the `usr` launcher sets
`--remote-debugging-port=9222`). The input URL is never stored or
printed; the resolved URL is the only stdout output.

## Tests

```sh
cd resolve && xsht test .
```

Tests drive the replay fixture driver in `fixtures/driver.xsh` against a
placeholder scenario. No real link is used in fixtures.
