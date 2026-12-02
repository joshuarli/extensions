# letterboxd-archive-cli

Save public Letterboxd film metadata to `$DL_ROOT/letterboxd`.

## Capture films by release month

Run `pnpm dl letterboxd films --year 2025 --month 1` to capture films whose
earliest Letterboxd/TMDB release dates fall in January 2025. The CLI attaches
to Chromium at `127.0.0.1:9222` by default. Pass `--cdp-url URL` or set
`LETTERBOXD_CDP_URL` to select another CDP endpoint.

The endpoint can be a headless Chromium browser. The CLI does not launch a
browser itself. It navigates once to Letterboxd, then uses same-origin browser
fetches for release-index fragments and film data. Letterboxd challenged a
fresh headless Helium session during live verification. Use a regular browser
endpoint if headless is blocked.

The CLI writes schema-version-2 `films-2025-01.json` and updates it
incrementally in batches, flushing pending records before exit. A schema-version-1 archive is treated as incomplete and every film
is refetched because version 1 lacks identifiers, crew, release, rating, and
review data. Re-running an interrupted version-2 command skips previously
saved film pages and adds missing records.

The archive includes identifiers, titles, runtime, release tables, synopsis,
genres, themes, studios, countries, languages, cast and crew, artwork URLs,
aggregate ratings, public statistics, and the twelve popular review cards
embedded on each film page. Long truncated review bodies are expanded through
Letterboxd's public full-text endpoint. It does not download images, comments,
recent reviews, lists, watch availability, or member activity.

Letterboxd pages are public, so a signed-in account should not be required.
If Letterboxd returns a Cloudflare challenge, open the public page in the
attached browser and retry. If it redirects to sign-in, the CLI reports that
the route requires an account.

Run `pnpm dl letterboxd --help` for options.
