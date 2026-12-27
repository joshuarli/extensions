# X archive on a bctl appliance

`x-archive-cli` can run against a dedicated bctl browser session instead of everyday Helium. The code path is implemented and a real run passed on 2026-11-17. Two conditions are unproven, and both need the owner.

On this path the CLI reads guest X cookies through the CDP gateway, sends GraphQL and media requests from the host over HTTPS, skips seeding from the extension, and refuses to fall back to everyday-browser cookies. Profiles take another path that no appliance run has exercised: `dl x download <handle> --backend=bctl` drives a hidden tab in the guest, so the guest itself must reach x.com. `x-archive-cli/test/backend.test.ts` covers session planning, and `x-archive-cli/test/state.test.ts` covers the credential cache.

## Run it

Point `X_ARCHIVE_BCTL` at a bctl executable, sign in once inside the guest browser, then archive:

```sh
export X_ARCHIVE_BCTL=/path/to/bctl
"$X_ARCHIVE_BCTL" profile login xarchive --url https://x.com --wait
pnpm dl x download self --backend=bctl
```

Complete any new-device or 2FA challenge in the guest browser. Pressing Enter in the login terminal stops the VM and saves the profile. Never send credentials through chat, and never import everyday-browser cookies as a substitute.

## What the 2026-11-17 run proved

The run used bctl `release-2b858053` and the shared `shadowdriver-ig` guest profile (`--session=shadowdriver-ig`). The sign-in survived a stop and a headless restart, and the command exited 0.

| Export | Posts | Media | Collection |
| --- | --- | --- | --- |
| bookmarks | 441 | 690 of 690 | main bookmarks complete; `folder_query_not_captured` |
| likes | 663 | 914 of 915 (1 unavailable) | complete |

Bookmark folders stay uncollected until a Helium session captures `BookmarkFoldersSlice` and `BookmarkFolderTimeline`. The archive came from the guest's X account, not the everyday browser's.

## What is unproven

- **A run with everyday Helium closed.** Helium was running during the 2026-11-17 run.
- **An unattended interval.** The owner needs to choose its length and the evidence that counts (start and end, outcome, renewal and recovery failures), or drop the requirement.

Passing fixtures, an open browser, or a short signed-in pilot proves neither. Keep account identifiers, cookies, bearer headers, and archive contents out of committed evidence.
