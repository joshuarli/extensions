# letterboxd-archive-cli

Save public Letterboxd film metadata to `$DL_ROOT/letterboxd`.

## Capture films by release month

Run `pnpm dl letterboxd films --year 2025 --month 1` to capture films whose
earliest Letterboxd/TMDB release dates fall in January 2025. The CLI attaches
to Chromium at `127.0.0.1:9222` by default. Pass `--cdp-url URL` or set
`LETTERBOXD_CDP_URL` to select another CDP endpoint.

The endpoint can be a headless Chromium browser. The CLI does not launch a
browser itself. A headless browser still runs Letterboxd's release-list page;
film details are fetched through the browser context without opening each film
page. Letterboxd challenged a fresh headless Helium session during live
verification. Use a regular browser endpoint if headless is blocked.

The CLI writes `films-2025-01.json` and updates it after each film. Re-running
the command skips previously saved film pages and adds missing records.
The archive includes metadata and poster/backdrop URLs. It does not download
images or save reviews, comments, ratings, or member activity.

Letterboxd pages are public, so a signed-in account should not be required.
If Letterboxd returns a Cloudflare challenge, open the public page in the
attached browser and retry. If it redirects to sign-in, the CLI reports that
the route requires an account.

Run `pnpm dl letterboxd --help` for options.
