Prefix: EXT
Next: 64

### EXT-55 · P2 · A stale discovery ledger lock holder can remove its successor lock

- **Area:** X discovery / follow ledger
- **Where:** `x-discovery-core/src/ledger.ts` (`withLock`); `lib/archive-lock.ts` (existing lock helper).
- **Problem:** The missing ledger directory, busy-loop and follow failure-exit defects were fixed by #69 and #70, with the existing synthetic filesystem and CLI controls passing; #76 also shares atomic ledger publication. The lock still removes a directory older than 60 seconds and unconditionally removes the path in the holder's `finally` block. A paused holder can therefore delete a successor's lock after stale replacement, allowing another writer to enter. This remaining ownership race is source-confirmed, not a demonstrated live-account incident.
- **Recommendation:** Establish and preserve the lock owner's identity during stale replacement and release so an old holder cannot remove its successor; evaluate the existing `lockArchiveFile` helper only if its semantics fit. Keep the missing-parent, immediate-permission-error, contention-wait and follow-exit behavior intact.
- **Acceptance:** A disposable synthetic stale-holder/successor test shows that old-holder cleanup cannot remove the current lock; the existing missing-directory, permission-error, contention and non-zero follow-failure tests still pass.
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

### EXT-60 · P3 · Remaining X and Apple Notes dependencies cross CLI and extension boundaries

- **Area:** Module boundaries
- **Where:** `x-client-core/src/client.ts`; `x-archive-cli/src/main.ts`; `x-discovery-cli/src/observe.ts`; `apple-notes-cli/src/import.ts`; `extension-tansu/src/client.ts` and `markdown.ts`.
- **Problem:** The three backend resolvers now live in their matching client-core packages, with compatibility reexports from the old CLI paths (#73, #85). The remaining X client imports credential capture and state helpers from x-archive-cli, X discovery imports its state writer, and x-archive-cli imports the discovery CLI. Apple Notes imports the Tansu client types and Markdown helpers from inside extension-tansu. The whole-tree import-direction guard is still missing.
- **Recommendation:** Finish moving the remaining shared X and Tansu/client helpers below their CLI and extension consumers, preserving existing credential/state and runtime contracts. Add the import-direction test that rejects a core package or lib importing CLI or extension packages.
- **Acceptance:** The import-direction test passes on the real tree and fails when a core package imports from a CLI or extension package; existing client and CLI behavior stays qualified.
- **Fix with:** api-surface-and-module-boundaries
- **Effort:** M

### EXT-61 · P3 · Some small-file writers still bypass shared atomic publication

- **Area:** Storage / duplicated logic
- **Where:** `lib/storage.ts` (`writeAtomicFile`); `chatgpt-archive-cli/src/storage.ts` (`writeAtomicText`); `x-archive-cli/src/state.ts` (`writeJsonFile`); `x-archive-core/src/render.ts`; `oedo-researcher/src/media.ts`; `instagram-archive-cli/src/fs.ts` (`writeAtomicBytes`).
- **Problem:** The shared writer now has production callers for Oedo small-file metadata, Instagram text and X discovery ledger publication (#74, #76, #83, #85). Unused storage exports and the obsolete Knip config were removed (#84, #86), and the old thread-media and thread-render files are absent. ChatGPT atomic text still uses a fixed `.part`, X state JSON uses `.tmp.<pid>`, and X rendered profile assets, Oedo image bytes and Instagram atomic bytes use fixed stage paths. These remaining writers differ in staging, durability and cleanup; their media and state contracts must be examined separately.
- **Recommendation:** Consolidate the remaining small-file atomic writers into `writeAtomicFile` while preserving each path's bytes, modes, replacement/cleanup behavior and existing state and media contracts. Review the buffered media paths individually; leave streaming media writers unchanged.
- **Acceptance:** Every small-file atomic write goes through `lib/storage.ts`, existing writer-specific behavior and failing-publication controls pass, streaming media writers remain unchanged, and no export in the shared module is used only by tests.
- **Fix with:** single-source-of-truth
- **Effort:** M

