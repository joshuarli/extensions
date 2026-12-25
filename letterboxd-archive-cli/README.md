# letterboxd-archive-cli

Save public Letterboxd film metadata to `$DL_ROOT/letterboxd`.

## Capture films by release month

Run `pnpm dl letterboxd films --year 2025 --month 1` to capture films whose
earliest Letterboxd/TMDB release dates fall in January 2025.

The CLI drives its own browser. On first use it starts Helium, Chromium, or
Google Chrome (the first installed under `/Applications`) with a dedicated
profile at `~/.local/state/dl/browser-profiles/letterboxd`
(`$XDG_STATE_HOME/dl/browser-profiles/letterboxd` when set). Chromium picks a
free debugging port and records it in the profile. Later runs find that
browser and reuse it, and quitting it is safe: the next run starts it again.
Your everyday browser profile and port 9222 are not touched. Pass
`--cdp-url URL` or set `LETTERBOXD_CDP_URL` to attach to another browser
instead.

A fresh profile meets an interactive Cloudflare check. The CLI brings that
tab to the front and waits up to five minutes for you to complete it. The
clearance is kept in the dedicated profile, so later runs proceed unattended
until Cloudflare asks again.

The CLI writes one SQLite archive, `letterboxd.sqlite` (schema version 9;
versions 4 to 8 migrate when opened), shared by every month crawl so people, taxonomies, and reviews are normalized
and deduplicated across films. Records flush in batched transactions and
pending rows flush before exit, so interruption never leaves a partial film.
Re-running an interrupted command skips previously saved film pages and adds
missing records. A `scans` table records each completed month.

The archive includes identifiers, titles, runtime, release tables, synopsis,
genres, themes, studios, countries, languages, cast and crew, artwork URLs,
aggregate ratings, public statistics, and the twelve popular review cards
embedded on each film page. Review bodies keep their original HTML, compressed
with zlib at the storage boundary; readers inflate in application code.
Long truncated review bodies are expanded through Letterboxd's public
full-text endpoint. Derivative and volatile decoration is deliberately
omitted: entity filter URLs, author avatars, derived plain-text copies of
review HTML, the 2x backdrop crop, fan-count display strings, and URLs that
are deterministic from slugs. It does not download images, comments, recent
reviews, lists, watch availability, or member activity.

Letterboxd pages are public, so a signed-in account should not be required.
If Letterboxd returns a Cloudflare challenge, open the public page in the
attached browser and retry. If it redirects to sign-in, the CLI reports that
the route requires an account.

## Crawl all films

Run `pnpm dl letterboxd films --all` to crawl every release year, newest
first, in one browser session. Each year scans its release index once and
fetches every film not already in the database; completed years are recorded
in the `scans` table (month 0). Interruption, crashes, and browser loss are
recoverable: re-running the same command resumes where the archive stopped.
Only `--all` saves a resume position; a month crawl never does. Older builds
let a month crawl save one, which could make `--all` skip the start of that
year. The first open of such an archive drops unfinished positions and marks
years finished after a month crawl as incomplete, so the next `--all` rescans
them and fetches only missing films. An interrupted month crawl left no record,
so to recheck a year finished by an older build, delete its month 0 row from
`scans`.
For unattended operation, complete the Cloudflare check once in the dedicated
browser first. `ops/supervised-crawl.sh` restarts the crawl after
crashes and after its memory-bounding rotation exits, and
`ops/crawl-watchdog.sh` exits loudly on completion, stalls, supervisor death,
or crash loops — stopping the crawl itself in the crash-loop case so a
deterministic failure cannot hammer Letterboxd — while rotating a consistent
sqlite backup every two hours.
Films the earliest-release index never lists can be backfilled by slug:
write one slug per line to a text file and run
`pnpm dl letterboxd films --slugs-file slugs.txt`. Slugs already in the
archive are skipped, so re-running the same file only fetches what is missing.

Watch the archive grow with `sqlite3 letterboxd.sqlite 'select count(*) from films'`.
A full crawl is multi-day at the default concurrency of 4; `--concurrency`
and `--pause-ms` tune parallelism, and `--rate` bounds the sustained request
rate in requests per second regardless of parallelism. Unbounded crawling
measures roughly 40 requests per second. If a genuine Cloudflare session
expiry ever redirects fetches to the sign-in route, the client recovers
with a backing-off navigation refresh; note the detector matches only the
exact auth routes, because films exist whose slugs end in `sign-in`.

Run `pnpm dl letterboxd --help` for options.
