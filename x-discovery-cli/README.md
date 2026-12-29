# Observe the X home feed and surface arthouse accounts

`x-discover` turns browser behavior into durable observations, then turns those observations into an explainable list of accounts posting about arthouse film and sharing download links. It reads your signed-in session over CDP and reuses the X Archive extension for captured GraphQL configuration. Every command also runs as `pnpm dl x discover <command>`.

XSH handles dispatch, help and flag parsing for all commands. The local commands
`bootstrap`, `derive`, `report` and `track` run directly in XSH. The remaining
commands pass parsed options to Node, which converts page limits and splits the
handle list with the original JavaScript rules.

```sh
pnpm dl x discover collect --feed=home-for-you --max-pages=5
pnpm dl x discover bootstrap
pnpm dl x discover enrich --handles=example_one,example_two --max-pages=1
pnpm dl x discover derive --check-links
pnpm dl x discover report
pnpm dl x discover track
pnpm dl x discover follow --handles=a,b --dry-run
pnpm dl x discover observe
```

Both `dl x discover` and the standalone Node entry point run `bootstrap`, `derive`, `report` and `track` through `x-discovery/main.xsh`. These commands need no browser. Only `derive --check-links` makes HTTP requests. It checks up to three links and limits redirects to project resource hosts. The native ranker supports printable ASCII handles and query keys. General Unicode comparison is still open. Reports and findings use the same project files and SQLite derivation keys as the TypeScript test reference. XSH reads saved author IDs and updates every matching post under the same persistent SQLite lock used by `track` and the TypeScript SDK. Repeated confirmations preserve the first timestamp. Clearing a status removes its timestamp. For ledger records that XSH cannot decode, the CLI delegates the local operation to the SDK for compatibility and line-specific diagnostics.

Every command takes `--project=NAME` (default `movies`). Each project has its own topic terms, resource hosts, output directory, and ledger, so a second discovery category can be added as another JSON file under `x-discovery-core/projects`. `track` appends notable finds to the local ledger at `$DL_ROOT/x/discovery/<project>/finds.jsonl` (override with `--ledger`); `follow` marks that ledger after X confirms a follow. Real ledgers stay in local state and are never committed; `docs/x-discover/movies/finds.synthetic.jsonl` is a synthetic fixture showing the record shape.

The CLI decodes home timelines in `x-discovery/home.xsh` with the profile
archiver’s tweet normalizer. Unrecognized post-bearing entries stop collection
before the cursor advances. For `enrich`, `x-discovery/profile.xsh` decodes
user timelines with the archive parser. It filters conversation modules by
the requested author and keeps standalone posts in page order. Profile
samples retain expanded links and use zero engagement counts.

If the pinned XSH JSON decoder cannot represent a
document (for example a 17 MiB string or an integer outside the signed 64-bit
range), the host uses the SDK parser for that page. Remove this fallback once
the native decoder accepts those inputs. Other native failures propagate.

The CLI uses `x-discovery/collection.xsh` for run metadata, leases, page and
failure transactions, and checkpoint reads. Each operation opens and closes its
own connection. The TypeScript SDK uses `x-discovery/initialize.xsh` to prepare
the same file format. XSH upgrades legacy observations to page zero and compresses
raw text pages in one transaction. Existing compressed pages retain their exact
bytes. If either upgrade fails, both legacy tables remain available for retry.
The CLI passes the serialized raw response separately from the parsed posts.
XSH checks its byte length before compressing it and checks lease ownership
inside the transaction that advances the cursor.

Offline commands share the run, post and derivation tables and leave legacy
collection data untouched.

`collect` starts a new observation run at the head of the selected feed. It commits each page transactionally to `discovery.db`: canonical post versions keyed by tweet id and content hash, per-run appearances with entry position and attribution, the continuation checkpoint, entry accounting, and the raw response, deflated, for later re-parsing. A second run for the same account is refused until the first ends. All runs are bound to the account read from the browser; a changed account stops the run before anything is saved.

`bootstrap` extracts candidate authors from your existing bookmarks and likes archives. `enrich` samples a bounded number of profile pages for named candidates so an account's normal posting mix can be judged separately from what your feed happened to surface. `derive` reads saved posts and writes `topics.json`, `links.json`, and `accounts.json`; results are cached by content hash and derivation version, so re-running does not redo work. `--check-links` probes up to three resource links with a separate budget. `report` prints the ranked accounts with source URLs, role, evidence, and uncertainty.

`observe` re-opens the home page, records initial, continuation, and fresh-run requests, and writes sanitized observations plus a derived request recipe under `outDir/observations` and `outDir/recipes`. Recipes name caller inputs, response dependencies, captured configuration, session material, and application-generated values. The checked-in recipes live in `x-client-core/recipes`.

The parser accounts for every timeline entry. Posts, cursors, promoted items, unavailable tweets, and unknown modules are counted; a module carrying posts that no decoder understands fails the page instead of silently dropping those posts. Classification separates three judgments: topic relevance, account consistency, and resource links. Posts with too little text return `insufficient_evidence` rather than a guess.

Press Ctrl-C to stop after the current page. The exit code is 130; a second Ctrl-C forces exit. Saved pages, appearances, and checkpoints are kept. A new scheduled run starts at the head of the feed rather than treating an all-known page as proof the feed is exhausted.

`--out DIR` selects the output directory (default `$DL_ROOT/x/discovery/<project>`, or `X_DISCOVERY_OUT`). `--cdp-url`, `--backend`, and `--session` select the browser session.
