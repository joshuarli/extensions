# Tansu import

Saves web pages and YouTube videos to a [Tansu](https://github.com/joshuarli/tansu) server as notes.

## Connect a server

1. On the server, run `tansu client add extension --scopes save,import`. It prints a token once.
2. Open the suite's settings page and enter the server address and the token in the Tansu section.
3. Select **Connect** and allow access to the server when Chrome asks.

The address must use HTTPS, except for a server on `127.0.0.1` or `localhost`. **Disconnect** removes the token and the access from this browser. The suite can always reach `127.0.0.1` and `localhost`, because Chrome grants those two addresses at install. Run `tansu client revoke CLIENT_ID` on the server to make the token useless elsewhere.

## Save a page

Open the page and select **Save to Tansu** in the popup, or press Ctrl+Shift+S (Command+Shift+S on a Mac). The toolbar badge shows ✓ when the note is saved and ! when it is not. The note holds the title, a link, the author, the date and the article text as the page showed it to you, so pages behind a login work. Menus and other clutter are left out. The page's address identifies the note, so saving the page again updates the note unless you edited it.

Pictures are converted to WebP and copied into the vault, up to 200 per page and 10 MiB each. A picture that cannot be copied stays a link to the site. Many pages load pictures from another address that does not allow copying. To copy those too, turn on **Read linked pages and copy pictures from every site** in the settings. Chrome then asks for access to all sites, which stays until you turn the setting off; **Disconnect** does not remove it.

## Import a link to a page

With the same setting on, the extension also imports links to pages you do not have open, such as links saved by an agent or shared from a phone. While it is off, those links wait on the server.

Anyone who holds a token with the `save` scope can add a link, so the extension reads the page signed out, over HTTPS only, and refuses addresses on a private network. The browser follows redirects itself, so a public site can send one request to a private address, as any web page can; the extension discards that answer. A page that needs a login, or that builds its text with JavaScript, cannot be read this way: open it and save it instead.

## Save a video

Open a YouTube video and save it the same way. The note holds the title, a link, the channel, the date and the full transcript. Chapters become headings, and each heading and paragraph links to its time in the video. Nothing is summarized. Saving the same video again does not create a second note.

## Import X bookmarks and ChatGPT conversations

Turn on **Import X bookmarks every hour** or **Import ChatGPT conversations every hour** in the Tansu section of the settings. Both are off until you turn them on, and both use the account that is signed in to this browser. For X, open <https://x.com/i/bookmarks> once so that the suite can see how the page asks for bookmarks.

- Each bookmark becomes one note with its text, links, pictures and quoted post. Later runs fetch only new bookmarks.
- Each conversation, archived ones included, becomes one note with the messages that ChatGPT shows. A conversation that continues updates its note, unless you edited the note. Files and pictures stay in ChatGPT.
- The first run reads everything and can take hours. It continues where it stopped after the browser restarts.
- When a run fails, the line under the setting says why and what to do. The next attempt starts by itself.

Turning an import off keeps its notes and forgets its position. Turning it on again reads the source from the beginning, without creating second notes.

## How a video import runs

The server keeps the list of saved links. Once a minute, and right after a save, the extension claims the links it can read, fetches each one, and sends the finished note back. Links saved elsewhere, for example by an agent, are imported the same way while the browser is open.

- A claim is a lease. If the browser closes during an import, the server offers the link again when the lease expires.
- A failure that may pass, such as a rejected request, is retried by the server's schedule. A link that is not a video fails at once.
- YouTube requests are made by the extension. The server never receives YouTube cookies.
- The token is kept in `chrome.storage.local`, which the suite closes to injected scripts.

To add a source that is read from a link, implement `ImportSource` from [src/imports.ts](src/imports.ts) and list it in [src/background.ts](src/background.ts).

## How a scheduled import runs

The server keeps the schedule and the position of each source, so any browser that is connected to the vault can continue the work. Once a minute the extension claims a source that is due, saves the items of one page, and then moves the position. A browser that closes in between causes a page to be read again, and the server recognizes the items it already has.

The extension pauses for 2.5 seconds before each further page of bookmarks and before each conversation. The server receives the finished notes and the position, which contains the account's id. It never receives cookies or access tokens from X or ChatGPT.

To add a source, implement `ScheduledSource` from [src/sources.ts](src/sources.ts), list it in [src/background.ts](src/background.ts), and add its checkbox to the suite's settings page. A `PullError` must name one action for the reader.

## How a page is saved

The worker reads the tab's HTML with `activeTab`, extracts the article with the bundled [defuddle-rs](vendor/defuddle-wasm/UPSTREAM.md) WebAssembly module, uploads the pictures, and sends the finished note. Nothing is injected into the page to stay. The WebAssembly module is why the suite's content security policy allows `wasm-unsafe-eval`. That allows compiling WebAssembly, not JavaScript `eval`.

## Test the installed extension

The browser test needs a `tansu` binary and a production build. Its responses are recorded or served locally, so it makes no outside request:

```sh
pnpm run dist
TANSU_BIN=/path/to/tansu pnpm run test:browser:tansu
```


### Web resource copy boundaries

Images on an explicitly saved page may be copied from the page's own HTTP(S) origin,
including a local page. Cross-origin local address literals, single-label names,
localhost and the `.localhost`, `.local` and `.home.arpa` suffixes are refused
before fetch or upload. Any readable redirect is checked before it is followed.
A refused image remains a non-embedded source reference when possible. Browser
redirects with hidden destinations are refused rather than followed. Agent-initiated
web imports retain the stricter public HTTPS hostname policy and omit credentials.
These URL-level checks do not guarantee DNS resolution, rebinding or proxy safety.
