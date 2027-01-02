# X profile archiver

Saves an X profile's posts, replies, reposts, reply threads and media to a
folder, as JSON and as HTML that opens offline. It is written in XSH and
reaches X through one hidden browser tab driven by
[shadowdriver-tab](https://github.com/joshuarli/shadowdriver#drive-one-tab-from-another-process).
Run `./dl x download HANDLE` or see `./dl x download --help` for the available options.

## Set up

1. Install the browser driver: `cargo install --locked --path ../shadowdriver --bin shadowdriver-tab`.
   `X_ARCHIVE_SHADOWDRIVER` names another build.
2. Sign in to X in a Chromium browser that has a CDP endpoint at
   `http://127.0.0.1:9222`, or pass `--cdp-url`. The headless
   `agent-helium` browser uses its own profile (`net.imput.helium-agent`),
   separate from the everyday browser's, and always runs headless, so its
   sign-in has to happen in that profile (for example a visible run of the
   same binary against the same profile) before the archive runs. A fresh
   agent profile has no session and fails with "This browser is not
   signed in to X" until then.
3. Run `./dl x download HANDLE`, or `xsh/run x-profile/main.xsh HANDLE` directly.

The launcher uses the runtime pinned in `xsh/runtime.lock` through
the vendored Buildlib bootstrap. Set `DL_XSH` to an `xsh` binary
to override it.

An archive holds what the signed-in account may see. Keep it out of Git and do
not publish it.

## What a run does

- **Feeds.** The tab opens the profile's Posts, Replies and Reposts pages. Each
  request repeats the one the page just sent, with another cursor, so query IDs
  and credentials are always current and never leave the tab. A page is saved in
  one transaction with the cursor that follows it. A feed that already reached
  its end stops at the first page whose posts are all saved.
- **Resuming.** An interrupted feed continues from its cursor, then reads again
  from the newest post down to what it already has. If X refuses a saved cursor,
  that feed starts over once and keeps its posts.
- **Threads.** Every saved reply names the post it answers. Posts the archive
  lacks are looked up one at a time, this account's own first, and followed
  upwards. X's answer that a post is gone is recorded and not asked again. A
  failed lookup is tried at most six times over all runs.
- **History.** X's feeds leave out some old posts. `--history 2021-11`,
  `--history 2021-01..2021-12` or `--history all` also searches X
  and adds what the feeds did not list. It goes month by month, but takes the months
  of a year with under 100 saved posts as one search, unless X stops that short.
  A month that ended is not searched again, except the current one. The run waits at least a minute before each search, because X
  showed its bot check to an account that searched faster. A long span takes several runs: each
  run stops after six hours, and the same command continues.
- **Limits.** The run waits when X's quota is spent, retries passing errors, and
  stops if the browser signs out, changes account or meets X's bot check. An answer
  that arrives after an account change is discarded.
- **Files.** Each output is written beside its target and renamed into place, so
  a failed or interrupted write leaves the previous file. A second run on the same
  folder is refused.

## Is an archive complete?

X's post counter also counts posts that it no longer shows, so the counter
cannot decide. `export_metadata` in `posts.json` records what can:

| Field | Complete when |
| --- | --- |
| `collection.feeds` | all three feeds say `terminated`: X marked the end of the list |
| `stats.context_unchecked`, `context_failed` | both 0: every reply's parent is saved or known to be gone |
| `stats.context_unreachable` | any number: X no longer returns these posts |
| `collection.search` | `ended` equals `periods`, and `added` is small beside `matches` |

The search row is a sample. `added / matches` over the searched months
estimates how much the feeds and threads missed; search more months if it is not
close to zero. X's search index itself can omit posts, so no result proves that a
deleted or hidden post never existed.

If X returns an empty page without an end marker, keep that period open.
Report its dates separately even if the Latest tab also shows no results.
For example, the Geoffrey Huntley archive has a January 2023 post that X's
search missed. An empty page cannot establish that the month was empty.

The two HTML exports can have different post counts. The folder export
includes every saved context post. The single file groups replies into
conversations and includes only those with a post from the archived account.
For an offline image check, scroll actual pictures into view and wait for
decoding. In the single file, an `img[data-image]` starts with a placeholder.
Its matching `#image-N` holds the picture if saved. A missing media picture
gets a notice when it enters the viewport.

## Differences from the TypeScript archiver it replaced

- It opens the older `archive.db` in place and upgrades it. The JSON keeps schema
  version 2.
- It needs no extension and no captured credentials, and it does not import
  profile archives that old extension versions kept in the browser.
- Only the current Posts, Replies and Reposts requests are used. The two retired
  timeline requests are gone.
- `posts.json` is compact, ordered newest first by post ID, and adds
  `collection.feeds`, `collection.search` and `stats.context_unchecked`.
- `debug.json` no longer lists request features.
- `--export-only` needs no browser and downloads nothing. The TypeScript command
  still fetched missing media; a run without the option does that.
- On the bctl backend, X is asked from the guest's browser instead of from the host.

## Code

`command.xsh` parses options and orders the work. `browser.xsh` owns the tab and
retries, `collect.xsh`, `history.xsh` and `threads.xsh` choose what to ask for,
`model.xsh` decodes X's answers and `store.xsh` keeps them. `output.xsh`,
`media.xsh`, `render.xsh` and `page.xsh` write the files. The styles and page
scripts are shared with the extension in `x-archive-core/src/render-assets.json`
and `page-assets.json`.

## Checks

```sh
cd x-profile
xsht test .
xsht check .
xsht lint .
```

`tests/archive.xsh` runs the command against `fixtures/driver.xsh`, which replays
recorded-shape answers in place of a browser: first and repeated runs, searches,
media, Ctrl-C, SIGTERM and SIGHUP, a second Ctrl-C, SIGKILL, a lost browser, a second run, refused cursors,
account changes, rate limits and failed writes. `tests/model.xsh` and
`x-archive-core/test/profile-feeds.test.ts` check the XSH and TypeScript decoders
against the same responses and the same expected posts. Neither contacts X.

To check a page in Chromium, evaluate JavaScript in it with the
[Shadowdriver example](https://github.com/joshuarli/shadowdriver/blob/master/examples/evaluate.xsh).
