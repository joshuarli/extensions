# dl resolve

Bypass one ad link (Linkvertise, Work.ink, Lootlinks, …) through
[bypass.vip](https://bypass.vip) and print the resolved URL on stdout:

```sh
dl resolve <url> [options]
```

Start Helium with CDP enabled first (the `usr` launcher sets
`--remote-debugging-port=9222`), and install `shadowdriver-tab` from
Shadowdriver `ba192dc` or later. The command opens one tab, submits the link
once through the site's own form, reads the result popup and closes the tab.
It never launches or stops the browser.

## hCaptcha checks

Bypass.vip runs an invisible hCaptcha for every link. Often nothing appears.
When a check opens, the command brings the tab to the front and you complete
it there. The command never answers a check itself. It waits up to five
minutes for a result, but hCaptcha can expire an unanswered check sooner; the
page then reports an error and the command asks you to run it again.

The tab is visible from the start because an hCaptcha token belongs to the
page that asked for it: completing a check in another tab does not help.

## Options

- `--backend NAME`: `helium`, the default and only backend.
- `--cdp-url URL`: attach to this CDP endpoint instead (or
  `RESOLVE_CDP_URL`). It must answer `/json/version`.
- `RESOLVE_SHADOWDRIVER` names another `shadowdriver-tab` executable.

The input URL is never stored or printed. The resolved URL is the only output
on stdout. Exit status is 0 for a result, 1 for a failure, including
an unknown backend, and 2 for a usage error. Ctrl-C closes the tab and ends the
run by that signal (130 in a shell); a second Ctrl-C forces it.

## Tests

```sh
cd resolve && xsht test .
```

Tests replay the browser through `fixtures/driver.xsh`. Never put a real link
in a fixture.
