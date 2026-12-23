# Tansu import

Saves links to a [Tansu](https://github.com/joshuarli/tansu) server and imports them as notes. YouTube videos are the only source so far.

## Connect a server

1. On the server, run `tansu client add extension --scopes save,import`. It prints a token once.
2. Open the suite's settings page and enter the server address and the token in the Tansu section.
3. Select **Connect** and allow access to the server when Chrome asks.

The address must use HTTPS, except for a server on `127.0.0.1` or `localhost`. **Disconnect** removes the token and the access from this browser. Run `tansu client revoke CLIENT_ID` on the server to make the token useless elsewhere.

## Save a video

Open a YouTube video and select **Save to Tansu** in the popup. The note holds the title, a link, the channel, the date and the full transcript. Chapters become headings, and each heading and paragraph links to its time in the video. Nothing is summarized. Saving the same video again does not create a second note.

## How an import runs

The server keeps the list of saved links. Once a minute, and right after a save, the extension claims the links whose hosts it can read, fetches each one, and sends the finished note back. Links saved elsewhere, for example by an agent, are imported the same way while the browser is open.

- A claim is a lease. If the browser closes during an import, the server offers the link again when the lease expires.
- A failure that may pass, such as a rejected request, is retried by the server's schedule. A link that is not a video fails at once.
- YouTube requests are made by the extension. The server never receives YouTube cookies.
- The token is kept in `chrome.storage.local`, which the suite closes to injected scripts.

To add a source, implement `ImportSource` from [src/imports.ts](src/imports.ts) and list it in [src/background.ts](src/background.ts).

## Test the installed extension

The browser test needs a `tansu` binary and a production build. YouTube responses are recorded, so it makes no outside request:

```sh
pnpm run dist
TANSU_BIN=/path/to/tansu pnpm run test:browser:tansu
```
