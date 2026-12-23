# Tansu import

Saves web pages and YouTube videos to a [Tansu](https://github.com/joshuarli/tansu) server as notes.

## Connect a server

1. On the server, run `tansu client add extension --scopes save,import`. It prints a token once.
2. Open the suite's settings page and enter the server address and the token in the Tansu section.
3. Select **Connect** and allow access to the server when Chrome asks.

The address must use HTTPS, except for a server on `127.0.0.1` or `localhost`. **Disconnect** removes the token and the access from this browser. The suite can always reach `127.0.0.1` and `localhost`, because Chrome grants those two addresses at install. Run `tansu client revoke CLIENT_ID` on the server to make the token useless elsewhere.

## Save a page

Open the page and select **Save to Tansu** in the popup, or press Ctrl+Shift+S (Command+Shift+S on a Mac). The toolbar badge shows ✓ when the note is saved and ! when it is not. The note holds the title, a link, the author, the date and the article text as the page showed it to you, so pages behind a login work. Menus and other clutter are left out. The page's address identifies the note, so saving the page again updates the note unless you edited it.

Pictures are converted to WebP and copied into the vault, up to 200 per page and 10 MiB each. A picture that cannot be copied stays a link to the site. Many pages load pictures from another address that does not allow copying. To copy those too, turn on **Copy pictures from every site** in the settings. Chrome then asks for access to all sites, which stays until you turn the setting off; **Disconnect** does not remove it.

## Save a video

Open a YouTube video and save it the same way. The note holds the title, a link, the channel, the date and the full transcript. Chapters become headings, and each heading and paragraph links to its time in the video. Nothing is summarized. Saving the same video again does not create a second note.

## How a video import runs

The server keeps the list of saved links. Once a minute, and right after a save, the extension claims the links whose hosts it can read, fetches each one, and sends the finished note back. Links saved elsewhere, for example by an agent, are imported the same way while the browser is open.

- A claim is a lease. If the browser closes during an import, the server offers the link again when the lease expires.
- A failure that may pass, such as a rejected request, is retried by the server's schedule. A link that is not a video fails at once.
- YouTube requests are made by the extension. The server never receives YouTube cookies.
- The token is kept in `chrome.storage.local`, which the suite closes to injected scripts.

To add a source that is read from a link, implement `ImportSource` from [src/imports.ts](src/imports.ts) and list it in [src/background.ts](src/background.ts).

## How a page is saved

The worker reads the tab's HTML with `activeTab`, extracts the article with the bundled [defuddle-rs](vendor/defuddle-wasm/UPSTREAM.md) WebAssembly module, uploads the pictures, and sends the finished note. Nothing is injected into the page to stay. The WebAssembly module is why the suite's content security policy allows `wasm-unsafe-eval`. That allows compiling WebAssembly, not JavaScript `eval`.

## Test the installed extension

The browser test needs a `tansu` binary and a production build. Its responses are recorded or served locally, so it makes no outside request:

```sh
pnpm run dist
TANSU_BIN=/path/to/tansu pnpm run test:browser:tansu
```
