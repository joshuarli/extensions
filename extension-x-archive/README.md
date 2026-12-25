# X Archive

This package holds everything the suite does on [x.com](https://x.com): saving
the open thread, and capturing the GraphQL credentials that `x-archive-cli`
needs. The terminal X archive tools own bookmark and profile exports.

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

Rendering lives in `x-archive-core/src/thread-html.ts` and `thread-style.ts`.

## Credential capture

The suite service worker observes `https://x.com/i/api/graphql/*` request
headers from x.com pages and stores the current query IDs, feature flags,
`fieldToggles`, authorization header, client UUID, and transaction ID in
`chrome.storage.local` under `x_bookmarks_credentials_<account id>`. The
account id comes from the `twid` cookie. Capture is serialized and concurrent
with page requests; it never records post content or writes secrets into an
export.

`x-archive-cli` reads that storage key from the extension service worker over
CDP to authenticate its own GraphQL calls (see `x-archive-cli/src/deps.ts`).
It reads cookies itself over CDP and keeps a 30-day credential cache when no
extension or signed-in browser is available.

Archives previously collected into the extension's IndexedDB are still read
by the CLI's legacy seeding path (`x-archive-cli/src/seed.ts`); the extension
no longer writes those databases and no migration is required.
