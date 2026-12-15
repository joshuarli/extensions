Prefix: EXT
Next: 50

### EXT-1 · P1 · Run the X archive CLI inside a bctl appliance instead of everyday Helium

- **Area:** Needs owner · authorize a live bctl run with everyday Helium closed and define the unattended interval
- **Where:** x-archive-cli/src/backend.ts, x-archive-cli/src/deps.ts, ~/repos/bctl (graphical profile login and CDP gateway); docs/EXT-1-bctl-qualification.md
- **Problem:** A live `dl x download self --backend=bctl` pilot passed on 2026-11-17 with bctl release-2b858053. The test account signed in to the shared `shadowdriver-ig` guest profile in headed mode, persisted across a headless restart, and exported bookmarks with the folder query unavailable and a complete likes scan. A run with everyday Helium closed and an owner-defined unattended interval remain unproven.
- **Recommendation:** Qualify the repaired browser and actual X login page first, then have the owner sign into the dedicated xarchive guest profile, flush/restart it, and run the real archive through bctl with everyday Helium closed. Reuse the existing 30-day captured-credential cache; keep GraphQL/media host-HTTPS and the no-extension path. Record a complete run and an unattended interval honestly; a short pilot does not establish overnight acceptance.
- **Fix with:** none
- **Effort:** M

### EXT-25 · P1 · Publish a versioned, restorable extension release

- **Area:** Release / operations
- **Where:** .github/workflows/ci.yml:66-89; extension-suite/src/identity.ts:2; README.md:47-55
- **Problem:** The suite version is hardcoded. CI builds the production bundle for installed-extension checks and uploads browser failure reports. It does not publish or retain the bundle as a release artifact. The README tells users to obtain a built folder from the person who supplied the extension, leaving no documented way to identify or restore a prior release.
- **Recommendation:** Stamp the release tag into the generated identity module, build and retain each published folder with its tag and commit, and document the restore path.
- **Fix with:** none
- **Effort:** M
- **Design:** docs/rfc/EXT-25-release-artifact.md

### EXT-26 · P1 · Remove real X discovery finds from the public repository

- **Area:** X discovery / privacy
- **Where:** docs/x-discover/movies/finds.jsonl:1-4; docs/x-discover/README.md:15-19; x-discovery-core/projects/movies.json:26; x-discovery-cli/src/run.ts:239,278; x-discovery-cli/src/follow.ts:31,73
- **Problem:** The public repository tracks four X discovery records with third-party handles, IDs and source URLs, plus links and follow metadata where present. The movies project and its guide still point to that file as the durable ledger. Default `track` runs append records there and `follow` updates their state.
- **Recommendation:** Replace it with synthetic fixtures, ignore real ledgers, move the durable record to local state, and get the owner's decision on a history purge.
- **Fix with:** none
- **Effort:** M
- **Design:** docs/rfc/EXT-26-discovery-ledger-privacy.md

### EXT-30 · P2 · Credentialed media fetches accept URLs from archived data

- **Area:** X / Instagram archive / security
- **Where:** x-archive-core/src/media.ts:100-114; x-archive-cli/src/media.ts:78-81; lib/x-session.ts:74-78; instagram-client-core/src/client.ts:313-316,619-625; instagram-client-core/src/session.ts:29-44
- **Problem:** The X and Instagram media fetchers attach session headers without validating the destination host. The set of legitimate media hosts and whether live responses can supply off-host URLs remain unproven.
- **Recommendation:** Determine which media hosts require session headers, limit credentialed requests to those hosts, and record rejected destinations as failures.
- **Fix with:** security
- **Effort:** S

### EXT-41 · P3 · ChatGPT archive completeness is sticky and early stop checks one page

- **Area:** ChatGPT archive / durable state
- **Where:** chatgpt-archive-cli/src/download.ts:89-108,200-208; chatgpt-archive-core/src/index.ts:84; chatgpt-archive-cli/test/parity.test.ts:43
- **Problem:** Once a scope is marked `complete`, later runs retain that flag and stop at the first page whose chats are all covered. The request uses `order=updated`, but coverage on one page cannot establish that later pages are covered. A live ordering sequence that leaves an unseen or outdated chat after the stopping point remains unproven.
- **Recommendation:** Require a full enumeration before marking or keeping complete, and clear complete on partial or stopped runs; prove the ordering case with a fixture.
- **Fix with:** durable-state
- **Effort:** M

### EXT-48 · P3 · Release-year crawl may miss films the release index never lists

- **Area:** Letterboxd archive / coverage
- **Where:** letterboxd-client-core/src/client.ts (scanYear); letterboxd-archive-cli/src/main.ts (--all loop); letterboxd-archive-cli/src/options.ts; /Volumes/Sync/letterboxd/legacy-letterboxd-2026-05.sqlite (table movie: slug, imdb_id, tmdb_id, rating_count)
- **Problem:** `films --all` only reaches films through the earliest-release index for each year. The legacy May 2026 crawl (160,831 films with at least 200 ratings, gathered from Letterboxd's by-year lists) gives a slug list to check coverage against. On 2026-12-05, with 2020-2026 finished, 621 legacy films from 2020-2025 were missing from letterboxd.sqlite by slug. 343 of them matched by TMDB ID because Letterboxd renamed the slug (the-good-boy-2025 is now heel-2025). About 278 remain, e.g. heathers-the-musical with 46k ratings. Whether those have an earliest release in a year not yet crawled, or never appear in the release index, is unproven until the crawl finishes. If the index skips them, the archive silently lacks well-known films.
- **Recommendation:** After `films --all` completes, list legacy films absent from films by slug, TMDB ID and IMDb ID, and spot-check a few on letterboxd.com to see why the index skips them. If real films are missing, add a fetch-by-slug mode to the CLI that reads a slug list through the existing readFilm path and saves the films.
- **Fix with:** none
- **Effort:** M

### EXT-49 · P3 · Source clients need a browser-worker transport for ingestion

- **Area:** X / ChatGPT archive / architecture
- **Where:** x-client-core/src/client.ts:1; x-client-core/src/recipe.ts; x-archive-core/src/parser.ts; x-archive-core/src/merge.ts; x-archive-core/src/render.ts:1-2; chatgpt-client-core/src/client.ts:1-12; chatgpt-client-core/src/browser.ts:1; chatgpt-archive-core/src/index.ts:41
- **Problem:** The X and ChatGPT client entry points pull in Playwright/CDP. X parsing and merging are already separate from the Node renderer, and the ChatGPT archive core already accepts an injected transport. The planned Tansu ingestion connectors need worker-compatible session calls and item mapping so the suite can fetch on `chrome.alarms` and upload batches while the server owns the cursor.
- **Recommendation:** Reuse the existing recipes, parsers and merge logic with a worker-compatible client transport. Add item mapping with provenance and a deduplication key at the ingestion boundary. Verify that the X connector bundles into the suite worker without Playwright or `node:` imports, then apply the same boundary to the ChatGPT connector.
- **Fix with:** api-surface-and-module-boundaries
- **Effort:** M
- **Blocked by:** owner: start Tansu roadmap phase 6 (ingestion)

### EXT-9 · P4 · Qualify live X and YouTube service boundaries

- **Area:** Service integration
- **Where:** x-archive-core/test/api.test.ts; extension-youtube-transcript/test/http.test.ts; extension-youtube-transcript/test/integration.test.ts:726; docs/EXT-1-bctl-qualification.md:70-99
- **Problem:** Automated service tests use fixtures or mocks. The EXT-1 pilot provides live evidence for X likes and bookmarks without the folder query. Live evidence for the remaining X operations and YouTube transcript compatibility is still missing.
- **Recommendation:** Define and run an owner-authorized live qualification for the remaining X operations and YouTube transcripts using suitable accounts. Retain no credentials or personal data in fixtures.
- **Fix with:** none
- **Effort:** M

