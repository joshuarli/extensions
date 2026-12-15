Prefix: EXT
Next: 50

### EXT-1 · P1 · Run the X archive CLI inside a bctl appliance instead of everyday Helium

- **Area:** Needs owner · authorize a live bctl run with everyday Helium closed and define the unattended interval
- **Where:** x-archive-cli/src/backend.ts, x-archive-cli/src/deps.ts, ~/repos/bctl (graphical profile login and CDP gateway); docs/EXT-1-bctl-qualification.md
- **Problem:** A complete `x download self --backend=bctl` run passed on 2026-11-17 with bctl release-2b858053: the test account signed in headed to the shared shadowdriver-ig guest profile, persisted across a headless restart, and exported bookmarks (folder query not captured) and likes (complete). Unattended reliability and a run with everyday Helium closed remain unproven. See the qualification record. 2026-11-21 re-check: the bctl seam and its planning/cache tests are intact and no offline defect reproduces; closing needs owner-performed real-account acceptance recorded in docs/EXT-1-bctl-qualification.md.
- **Recommendation:** Qualify the repaired browser and actual X login page first, then have the owner sign into the dedicated xarchive guest profile, flush/restart it, and run the real archive through bctl with everyday Helium closed. Reuse the existing 30-day captured-credential cache; keep GraphQL/media host-HTTPS and the no-extension path. Record a complete run and an unattended interval honestly; a short pilot does not establish overnight acceptance.
- **Fix with:** none
- **Effort:** M

### EXT-25 · P1 · Publish a versioned, restorable extension release

- **Area:** Release / operations
- **Where:** .github/workflows/ci.yml:18-71; extension-suite/src/identity.ts:3; README.md:17-23
- **Problem:** The shipped version is a literal in source, no workflow packages or retains dist/extension-suite, and README.md tells users to obtain a folder from a person; a bad release cannot be identified or restored without rebuilding an old commit.
- **Recommendation:** Stamp the release tag into the generated identity module, build and retain each published folder with its tag and commit, and document the restore path.
- **Fix with:** none
- **Effort:** M
- **Design:** docs/rfc/EXT-25-release-artifact.md

### EXT-26 · P1 · Remove real X discovery finds from the public repository

- **Area:** X discovery / privacy
- **Where:** docs/x-discover/movies/finds.jsonl:1-17; docs/x-discover/README.md:15,32; TODO.md:36
- **Problem:** The committed ledger exposes 17 real third-party handles, author IDs, tweet IDs, post text, resource links and follow timestamps; the README calls it the durable record and normal track and follow runs append more.
- **Recommendation:** Replace it with synthetic fixtures, ignore real ledgers, move the durable record to local state, and get the owner's decision on a history purge.
- **Fix with:** none
- **Effort:** M
- **Design:** docs/rfc/EXT-26-discovery-ledger-privacy.md

### EXT-30 · P2 · Credentialed media fetches accept URLs from archived data

- **Area:** X / Instagram archive / security
- **Where:** x-archive-cli/src/media.ts:77-81; lib/x-session.ts:61-66; x-archive-core/src/media.ts:69-95; instagram-client-core/src/client.ts:424-430
- **Problem:** Media URLs come from archived posts and manifests and are fetched with the full cookie header and no host allowlist; an attacker-controlled URL would exfiltrate the session. Parked: no reachable attacker-controlled URL source was proven, and an allowlist could drop legitimate CDN hosts. Unblock by proving a live X or Instagram response can supply an off-host media URL, then enumerate the exact host set.
- **Recommendation:** Allowlist media hosts before attaching cookies, record rejected URLs as failures, and prove a reachable input source with a fixture first.
- **Fix with:** security
- **Effort:** S

### EXT-41 · P3 · ChatGPT archive completeness is sticky and early stop checks one page

- **Area:** ChatGPT archive / durable state
- **Where:** chatgpt-archive-cli/src/download.ts:102-105,200-208; chatgpt-archive-core/src/index.ts:84
- **Problem:** complete is never reset and listScope stops when the first page is fully covered, so a chat updated later outside that page can stay unarchived. Parked: the live ordering sequence that produces this is unproven. Unblock with a fixture that marks the scope complete, then adds an unarchived chat outside the first page and shows it missing from a later export.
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

### EXT-49 · P3 · Source cores cannot run in a browser worker

- **Area:** X / ChatGPT archive / architecture
- **Where:** x-archive-core/src/render.ts:1-2; lib/assets.ts:1-3; lib/archive-lock.ts:1-2; lib/profile-browser.ts:1-4; x-client-core/src/client.ts; x-archive-core/src/parser.ts; x-archive-core/src/merge.ts; chatgpt-archive-core/src
- **Problem:** Request recipes, parsing, and merging are pure, but the cores pull in node:fs, node:sqlite, and node:child_process through rendering, asset storage, locking, and the CDP profile browser. Tansu's ingestion design runs browser connectors inside extension-suite: they fetch with the user's session on chrome.alarms and upload item batches to a server that owns the cursor. That host cannot load these modules, so every source would be reimplemented for the extension.
- **Recommendation:** Split each source core into a browser-safe package (request recipes, parsing, merge, mapping to an ingest item with provenance and a dedup key) behind a storage interface, and keep filesystem, SQLite, rendering, and CDP in the CLI host. Prove it by bundling the X core into the suite worker with no node: imports. Start with X, then ChatGPT.
- **Fix with:** api-surface-and-module-boundaries
- **Effort:** M
- **Blocked by:** owner: start Tansu roadmap phase 6 (ingestion)

### EXT-9 · P4 · Qualify live X and YouTube service boundaries

- **Area:** Service integration
- **Where:** x-archive-core/test/api.test.ts; extension-youtube-transcript/test/http.test.ts; extension-youtube-transcript/test/integration.test.ts
- **Problem:** Service tests use fixtures or mocks, leaving compatibility with live X and YouTube endpoints unverified.
- **Recommendation:** Define and run an owner-authorized live qualification using suitable accounts and retain no credentials or personal data in fixtures.
- **Fix with:** none
- **Effort:** M

