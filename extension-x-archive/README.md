# X Archive

This package holds everything the suite does on [x.com](https://x.com): saving
the open thread or profile and capturing GraphQL request metadata. The terminal tools own bookmarks, likes and archives that
update in place.

## Save a thread

Open a post while signed in to X and choose **Download thread** in the
extension popup. The download is a Onefile archive named
`X thread — … (timestamp).portable.html`. It opens offline with its pictures by
double-clicking it.

The page follows the system light or dark setting. Consecutive posts by one
author are grouped, each time links to the post on X, and a reply whose parent
is not the post above it links to that parent. Times use the time zone of the
browser that saved the thread. Pictures and avatars are bundled; a video is
saved as its poster with a link to the file on X. The handles that X puts in
front of a reply are left out of the page, except inside a quoted post. The
Markdown copy of the thread in `script#x-thread-markdown` keeps them.

The save reads the conversation from the page, or asks X with the last captured
`TweetDetail` request. When neither works it reloads the post once to capture a
new request. It follows up to 20 further pages of replies; if X fails or has
more, the footer and the status say that some replies are missing.

Rendering lives in `x-archive-core/src/thread-html.ts` and `post-html.ts`; the
styles and page scripts are in `page-assets.json`.

## Save a profile

Open a profile while signed in to X and choose **Download profile** in the
extension popup. The suite opens the Posts, Replies and Reposts tabs in the
background for a few seconds to capture fresh requests, then reads each timeline
about 20 posts at a time and downloads `X profile @handle DATE.html`. The popup can be
closed; reopening it on the same profile shows the progress. **Stop and save**
ends the reading and saves what was read.

X lists only part of a long account. The page header gives the number of posts
in the file and, when X counts more, how many are absent. If X fails part-way,
the posts read so far are saved and the status names the reason.

The page shows conversations newest first by year. The account's own posts have
their date in the margin; everyone else's carry a name and avatar. A reply whose
parent was not read links to it on X. The terminal command
`x download <handle> --single-file` writes the same page and also includes those
parents. Pictures are stored in the file and decoded when they scroll near, so
a file with thousands of posts still opens quickly.

Rendering lives in `x-archive-core/src/profile-html.ts`. The terminal command is a
separate program, [x-profile](../x-profile/README.md), that shares its styles, page
scripts and test responses.

## Credential capture

The suite service worker observes `https://x.com/i/api/graphql/*` request
headers from x.com pages and stores the current query IDs, feature flags,
`fieldToggles`, authorization header, client UUID, and transaction ID in
`chrome.storage.local` under `x_bookmarks_credentials_<account id>`. The
account id comes from the `twid` cookie. Capture is serialized and concurrent
with page requests; it never records post content or writes secrets into an
export.

## Terminal archives

Run `./dl x download --help` for the command options. The
[native browser client](../x-archive/browser.xsh) uses a signed-in Shadowdriver
tab for X requests. The terminal tools keep bookmarks and likes in separate
SQLite databases.

On Helium, `./dl x download self` checks the suite over CDP and can load
`dist/extension-suite` if it is missing. The [importer](../x-archive/seed.xsh)
reads the account's legacy IndexedDB stores from the extension worker.
Each collection commits its posts, folders and initial checkpoint together.
An existing local checkpoint wins. The extension no longer writes these stores.
If the worker is unavailable the summary records the failure and collection
continues locally. The bctl backend skips this import.
