Prefix: EXT
Next: 64
### EXT-50 · P1 · A Letterboxd month scan makes a later --all crawl skip the start of that year and mark it complete

- **Area:** Letterboxd archive / crawl state
- **Where:** letterboxd-archive-cli/src/main.ts:99-125,155; letterboxd-archive-cli/src/sqlite-store.ts:194,1107; letterboxd-client-core/src/client.ts:399-405,456-465,498-500
- **Problem:** scan_positions is keyed by year only, and month scans write to it through the same onScanPageComplete callback as year scans but never clear it. A later films --all resumes that year from the month scan's last page. The alignment check passes because both scans read the same release-index URL. Films on earlier pages that the month scan read but did not save are never fetched, and the year is then recorded complete, so every later --all skips it. A December scan leaves almost the whole year missing. Proven against the real store and URL builder: after a month scan ending on page 7, scanPosition(2025) returned page 7, the alignment check held, and completedYears then included 2025. The browser page loop was read, not run.
- **Recommendation:** Write and read scan positions only for year crawls. Ignore a stored position for a year that has month rows in scans and no completed year row, because its origin is unknown. Before trusting an existing archive, list years that have both month > 0 and month = 0 rows in scans and recrawl them.
- **Acceptance:** A test runs a multi-page month scan and then an --all scan of the same year, and sees the year scan start at page 1 and save the films the month scan passed over.
- **Fix with:** root-cause
- **Effort:** S

### EXT-51 · P1 · dl ig --saved without a username archives nothing and reports success, and a bare dl ig update stops at the first saved or tagged collection

- **Area:** Instagram archive / targets
- **Where:** instagram-archive-cli/src/main.ts:22-27,107-140; instagram-archive-cli/src/store.ts:31-37; instagram-archive-cli/src/scan.ts:46-69; instagram-client-core/src/client.ts:267-270; instagram-archive-cli/README.md:41-43
- **Problem:** targetsFor returns the placeholder "account" for --saved with no target, and collectionKey treats it as a username. The client then opens /account/saved/all-posts/, a stranger's page, instead of the signed-in account's Saved tab. An empty page counts as success, so the scan records 0 posts, sets complete and exits 0. Separately, get and update with no target take every key from the database but apply the profile kind to all of them, so account-saved or alice-tagged throws "Collection kind mismatch" and the remaining collections are never updated. Both were reproduced with the real scanTarget and an in-memory ArchiveDb: the Saved lookup received username "account", and a bare update threw for account-saved and bob-tagged. The CLI tests always pass an explicit target.
- **Recommendation:** Return typed targets (key, kind, username or null) from targetsFor. Use null for the signed-in account's Saved tab and the stored kind for collections read from the database. Fail a saved scan that finds no posts and no Saved page marker instead of marking it complete.
- **Acceptance:** Tests show that --saved with no target asks the client for username null, that a bare update over a profile, a saved and a tagged collection processes all three, and that an unrecognized empty Saved page exits non-zero.
- **Fix with:** make-invalid-states-unrepresentable
- **Effort:** S

### EXT-52 · P2 · X thread archive can save a different or partial thread without saying so

- **Area:** X thread archive / capture
- **Where:** extension-x-thread-archive/src/background.ts:103-133,167-172; x-archive-core/src/thread-posts.ts:23-45; x-archive-core/src/conversation.ts:123-131,152-157
- **Problem:** saveXThread prefers the conversation payload embedded in the page HTML and never checks that the requested post is in it. Requesting id 1111111111111111111 against the conversation fixture produced an archive of three other posts labelled with the requested URL. In the browser this needs a payload left in the DOM after moving from one post to another inside X, which is unproven on live X. Separately, both extractors discard timeline cursors, so only the replies in the first response are saved, and the result still says "X thread saved". The archive gives no sign that replies are missing.
- **Recommendation:** Reject a payload that lacks the focal post and fall through to TweetDetail. Return the remaining cursors from the extractors, then either page through them with a bound or mark the archive and status as partial.
- **Acceptance:** Tests show that a payload without the focal post is never archived and that a response with a remaining cursor either fetches the next page or yields a result marked partial in both the HTML and the popup.
- **Fix with:** root-cause
- **Effort:** M

### EXT-53 · P2 · X thread archive's reload fallback can never succeed and always waits 60 seconds

- **Area:** X thread archive / capture
- **Where:** extension-x-thread-archive/src/conversation-page.ts:11-35,45-72; extension-x-thread-archive/src/background.ts:120-133
- **Problem:** fetchConversationViaPageReload installs a fetch hook in the page and then reloads the tab, which discards the page's window and the hook with it. Nothing reinstalls it, so the poll reads undefined until the timeout. Reproduced in headless Chromium with the real functions: without a reload the hook captured the payload; after a reload the page received TweetDetail but the hook was gone and the payload was undefined. The path runs whenever the page has no embedded payload and no TweetDetail request was captured, which is the normal first use. The user waits a minute and sees a timeout. A second try can work because the worker captured the query during the reload.
- **Recommendation:** Delete the page hook. After the reload, wait for the suite's webRequest capture to store TweetDetail credentials and then use the existing GraphQL path.
- **Acceptance:** A browser test with a stub X page and no stored TweetDetail credentials saves the thread on the first click, and conversation-page.ts no longer patches fetch.
- **Fix with:** root-cause
- **Effort:** M

### EXT-54 · P2 · dl chatgpt dedup works once per archive and then always fails

- **Area:** ChatGPT archive / dedup index
- **Where:** chatgpt-archive-cli/src/dedup.ts:78-85; chatgpt-archive-cli/src/storage.ts:95-101; chatgpt-archive-cli/test/fakes.ts:65; chatgpt-archive-cli/test/dedup.test.ts:84
- **Problem:** The index is published with ArchiveFs.rename, which refuses to replace an existing file. Any rebuild therefore fails with "Refusing to overwrite existing media file: .../nodes.jsonl" and leaves the .part files behind. The archive is append-only, so the index goes stale after the next download and cannot be refreshed without deleting it by hand. Reproduced on a real directory with two calls. The existing test for rebuilding passes only because the in-memory fake overwrites. The usage text also never mentions dedup, so dl chatgpt dedup --help prints help for download only.
- **Recommendation:** Add a replacing rename to ArchiveFs and use it for the three index files. Make the fake's rename refuse an existing file as the real one does. Add dedup to the usage text.
- **Acceptance:** A test on a real temporary directory builds the index twice, gets the updated content the second time, and finds no .part files. dl chatgpt --help lists dedup.
- **Fix with:** root-cause
- **Effort:** S

### EXT-55 · P2 · dl x discover follow can follow an account and then report failure after a 10 second busy loop, or fail and exit 0

- **Area:** X discovery / follow ledger
- **Where:** x-discovery-core/src/ledger.ts:25-45; x-discovery-cli/src/follow.ts:32,69-79; x-discovery-cli/src/main.ts:65-83
- **Problem:** withLock treats every mkdir error as contention and retries without sleeping. When the ledger's directory does not exist, as on a fresh project or a new --ledger path, it spins for 10 seconds and throws "Timed out waiting for the ledger lock". markFollowed runs after X has accepted the follow, so the account is followed, the command says it failed, and the ledger does not record it. Measured with the real function: 10,004 ms elapsed and 6,828 ms of CPU. The follow command also exits 0 when every handle fails. The lock carries no owner token, so a holder paused for more than 60 seconds can delete its successor's lock.
- **Recommendation:** Create the ledger directory before locking, rethrow any error other than EEXIST, and wait between retries. Reuse lockArchiveFile from lib/archive-lock.ts if its semantics fit. Exit 1 from follow when any handle fails.
- **Acceptance:** Tests show that markFollowed works when the directory is missing, that a permission error surfaces immediately, and that follow exits non-zero when a handle fails.
- **Fix with:** root-cause
- **Effort:** S

### EXT-56 · P3 · A crash during a ChatGPT archive write blocks later runs or hides the next record

- **Area:** ChatGPT archive / durable state
- **Where:** chatgpt-archive-cli/src/download.ts:147,197; chatgpt-archive-cli/src/storage.ts:58-72; chatgpt-archive-cli/src/state.ts:18-50; chatgpt-archive-cli/src/main.ts:16
- **Problem:** manifest.json is written in place, while state.json beside it is written atomically. A crash or full disk that truncates the manifest makes every later download stop with "The archive manifest is unreadable" until someone deletes the file. records.jsonl is appended without checking that it ends in a newline, so after a torn write the next complete record joins the torn line and every reader skips both without a message. The next run fetches the chat again. Both were reproduced with the real filesystem adapter.
- **Recommendation:** Write the manifest with writeAtomicText. Before the first append of a run, add a newline if the file does not end in one. Report the number of undecodable lines in the summary.
- **Acceptance:** Tests on a real directory show that a record appended after a torn line is readable and that the summary counts the torn line. The manifest goes through the atomic write path.
- **Fix with:** root-cause
- **Effort:** S

### EXT-57 · P3 · X discovery corrupts stored raw pages when a legacy database had none

- **Area:** X discovery / schema migration
- **Where:** x-discovery-core/src/store.ts:163-181,310,424-447
- **Problem:** migrateRawPages returns early when the table is empty and leaves the old TEXT column in place. New pages are then stored compressed in that table, and the next open compresses them a second time. Reproduced with the real store: rawPage returned the page after commit and threw a JSON error after reopening. It needs a database created before the BLOB change that never saved a page. Raw pages have no CLI reader today, so the damage appears only when they are needed for re-parsing.
- **Recommendation:** Rebuild the table whenever the column type is not BLOB, including when it is empty, and compress only rows whose stored value is a string.
- **Acceptance:** A test opens an empty legacy table, commits a page, reopens twice, and reads the same page back.
- **Fix with:** root-cause
- **Effort:** S

### EXT-58 · P3 · Instagram archives do not record or check which account they belong to

- **Area:** Instagram archive / account identity
- **Where:** instagram-archive-cli/src/main.ts:33-38,86-92; instagram-client-core/src/client.ts:357-363; instagram-client-core/README.md:26-34; instagram-archive-cli/src/archive-db.ts:88-120
- **Problem:** connectInstagram can refuse a changed account, and its README describes that guard, but the CLI never passes expectedAccountId and archive.db stores no account. Signing in to another account and scanning Saved again adds that account's posts to the first account's collection with no warning. The ChatGPT and X discovery CLIs already pass the guard. Confirmed by reading every caller; not exercised against a live session.
- **Recommendation:** Store the account id in archive.db on the first scan, pass it to both connect calls, and stop on a mismatch with a message that names --out.
- **Acceptance:** A test opens an archive created by account A, connects as account B, and sees a refusal before any write.
- **Fix with:** root-cause
- **Effort:** M

### EXT-59 · P3 · Saving a page to Tansu or Onefile fetches loopback addresses the page names

- **Area:** Tansu import, Onefile / untrusted input
- **Where:** extension-tansu/src/page-images.ts:36-90; extension-tansu/src/manifest.fragment.ts:3; extension-tansu/src/x-bookmarks-source.ts; onefile-core/src/fetch-resource.ts
- **Problem:** copyPageImages requests every image URL in the Markdown, and the manifest grants the worker http://127.0.0.1 and http://localhost. A saved page can therefore make the extension send a GET to a service on the owner's machine and copy the response into the note. In a bookmarked post, an exclamation mark directly before a link turns the link into an image, so the hourly import does this without a click. Reproduced: a post linking to a loopback server produced one request and one upload. The attacker cannot read the response, so the exposure is limited to unwanted GET requests. Onefile has the same behavior: saving a page that names a loopback image produced one request and put the response in the local archive, which leaks only if the owner shares that file.
- **Recommendation:** Skip image URLs whose host is loopback, private or link-local unless the saved page has the same origin. Escape an exclamation mark that precedes a generated link. Apply the same host rule in Onefile's resource fetch.
- **Acceptance:** Tests show that neither Tansu nor Onefile requests a loopback image URL from a remote page, and that post text ending in an exclamation mark before a link stays a link.
- **Fix with:** none
- **Effort:** S

### EXT-60 · P3 · Client libraries import the CLIs that use them

- **Area:** Module boundaries
- **Where:** chatgpt-client-core/src/client.ts:3; instagram-client-core/src/client.ts:3; x-client-core/src/client.ts:5-9; x-archive-cli/src/main.ts:5; x-discovery-cli/src/observe.ts:4; apple-notes-cli/src/import.ts:2-3
- **Problem:** Each client-core package imports its backend settings from the matching archive CLI, and x-client-core also imports credential capture and state files from x-archive-cli. The result is three package cycles: ChatGPT, Instagram, and x-client-core with x-archive-cli and x-discovery-cli. apple-notes-cli also imports the Tansu client from inside extension-tansu. A change to a CLI's flags or state layout can break a library and its other users, and nothing rejects a new edge. No file-level import cycle exists today.
- **Recommendation:** Move the three small backend modules into the client-core packages that need them, and move X credential capture and state paths below both X CLIs. Then add a test that fails when a core package or lib imports a CLI or extension package.
- **Acceptance:** The import-direction test passes, and fails when a core package imports from a CLI.
- **Fix with:** api-surface-and-module-boundaries
- **Effort:** M

### EXT-61 · P3 · The shared atomic-write helper has no callers while six packages keep their own versions

- **Area:** Storage / duplicated logic
- **Where:** lib/storage.ts:69-89; oedo-researcher/src/store.ts:40-55; oedo-researcher/src/media.ts:36; instagram-archive-cli/src/fs.ts:32-45; chatgpt-archive-cli/src/storage.ts:64-72; x-discovery-core/src/ledger.ts:47-57; x-archive-cli/src/state.ts:104-120; x-archive-core/src/render.ts:355-363
- **Problem:** writeAtomicFile in lib/storage.ts uses a unique temporary file and syncs the file and directory, but only its test imports it. The rest of the module is also unused outside tests. The live copies disagree: some skip fsync, and some use a fixed .tmp or .part name that two processes can share. A durability fix has to be made in each package, and readers of lib/storage.ts will assume it is in force. Other code with no production caller found in the same pass: x-archive-core/src/thread-media.ts, x-archive-core/src/thread-render.ts, and scripts/knip.json.
- **Recommendation:** Move the small-file writers to writeAtomicFile and delete the unused parts of lib/storage.ts, thread-media.ts, thread-render.ts and knip.json. Leave streaming media writers as they are.
- **Acceptance:** Every small-file atomic write goes through lib/storage.ts, and no export in that module is used only by tests.
- **Fix with:** single-source-of-truth
- **Effort:** M

### EXT-62 · P3 · CLI process tests fail on a busy machine because five process starts share a 5 second limit

- **Area:** Tests / reliability
- **Where:** instagram-archive-cli/test/cli-process.test.ts:53-68; vitest.config.ts:3-7
- **Problem:** The Instagram process test starts the CLI five times under Vitest's default 5 second limit. It timed out twice during this review, once in the full run and once alone, and passed later on the same machine. A single start took 0.3 seconds with a load average of 66, so the CLI itself is not slow. Commit 2495147 raised the limit for the same reason in the X archive tests only, so each new process test can bring the failure back.
- **Recommendation:** Give process-spawning tests one shared, larger limit, for example a separate Vitest project for *-process.test.ts files, and remove the per-test exception.
- **Acceptance:** Every *-process.test.ts file takes its limit from one setting, and the Instagram file passes while the full suite runs in parallel.
- **Fix with:** test-audit
- **Effort:** S

### EXT-63 · P3 · dl ig advertises follow and get-post, which attach to the browser and then refuse

- **Area:** Instagram archive / CLI contract
- **Where:** instagram-archive-cli/src/args.ts:21,37-38,49-50; instagram-archive-cli/src/main.ts:40-55,86-98
- **Problem:** The help text lists follow and get-post, and calls follow the only state-changing command. Both always end in "not available in this port", but only after creating the archive directory and database and attaching to the live browser, where they open an Instagram tab if none exists. During this review a --dry-run of follow created ~/.local/share/dl/ig and connected to the running browser. --refresh and --dry-run are parsed but have no effect on any command.
- **Recommendation:** Remove follow, get-post, --refresh and --dry-run from the parser and the help text.
- **Acceptance:** dl ig follow exits 2 as an unknown command without creating a directory or opening a connection, and the help lists only working commands and options.
- **Fix with:** delete
- **Effort:** S
