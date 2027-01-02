# dl

This repository builds one Chromium Manifest V3 extension with seven features:

- **Allow Right-Click** toggles right-click, text selection, copy, paste, and drag support on the current tab.
- **YouTube Transcript Copier** copies a video's transcript or SRT subtitles and supports a preferred transcript language. See the [YouTube user guide](extension-youtube-transcript/README.md).
- **X Archive** saves the open X post and its thread as an offline-openable Onefile archive. See the [X Archive guide](extension-x-archive/README.md).
- **Onefile** saves the active tab as an offline-openable universal self-extracting ZIP (`.u.zip.html`). See the [Onefile guide](extension-onefile/README.md).
- **Hacker News Archive** saves the complete public discussion as standalone HTML with embedded structured JSON. See the [archive guide](extension-hackernews-archive/README.md).
- **ChatGPT Organizer** reviews, marks and bulk-organizes ChatGPT conversations with a resumable queue and a backup before deletion. See the [ChatGPT Organizer guide](extension-chatgpt/README.md).
- **Tansu import** saves web pages, YouTube videos with their full transcript, X bookmarks and ChatGPT conversations to a Tansu server as notes. See the [Tansu import guide](extension-tansu/README.md).

The `extension-*` packages remain separate source and test units; [extension-suite](extension-suite) composes every one of them into one worker, manifest, popup, and options page. There is no separately installable feature extension: if a directory starts with `extension-`, it belongs in the suite.

## Command line

Run `./dl <command>` from this checkout, or add a `dl` link to a directory on your PATH. For example, from the repository root on macOS or Linux:

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/dl" ~/.local/bin/dl
```

Give `dl` a link and it picks the command: `dl https://youtu.be/ID` saves the
video, and `dl https://news.ycombinator.com/item?id=1` prints the discussion. A
page with no command of its own, including a single X post, is saved with
Onefile. Options after the link go to that command.

| Command | Purpose | Default output |
| --- | --- | --- |
| [`dl chatgpt`](chatgpt/main.xsh) | Archive ChatGPT conversations | `$DL_ROOT/chatgpt` |
| [`dl ig`](instagram/README.md) | Archive Instagram posts, reels, and saved collections | `$DL_ROOT/ig` |
| [`dl letterboxd`](letterboxd/README.md) | Archive public Letterboxd film metadata | `$DL_ROOT/letterboxd` |
| [`dl oedo`](oedo-researcher/README.md) | Research Oedo Antique Market photos and vendors | `$DL_ROOT/oedo-researcher` |
| [`dl onefile`](onefile-cli/README.md) | Save pages as self-extracting HTML archives | `$DL_ROOT/onefile` |
| [`dl x`](extension-x-archive/README.md) | Archive X bookmarks, likes, and [profiles](x-profile/README.md) | `$DL_ROOT/x` |
| [`dl x discover`](docs/x-discover/README.md) | Analyze X feeds and track discovery candidates | `$DL_ROOT/x/discovery/<project>` |
| [`dl hn`](extension-hackernews-archive/README.md) | Archive Hacker News discussions | stdout |
| [`dl resolve`](resolve/README.md) | Bypass an ad link through bypass.vip (Helium CDP; you complete any hCaptcha check) | stdout |
| [`dl apple-notes`](apple-notes-cli/README.md) | Copy Apple Notes into Tansu once | Tansu |
| [`dl youtube`](youtube-transcript-cli/README.md) | Fetch YouTube transcripts or subtitles | stdout |
| [`dl youtube download`](youtube/README.md) | Save YouTube videos, audio, and playlists | `$DL_ROOT/youtube` |

Set `DL_ROOT` to change the default `~/.local/share/dl`. An explicit `--out`
takes precedence over command-specific environment overrides, which take
precedence over the shared root.

To move an existing archive, stop its writers and ensure the destination is
absent. Under `~/.local/share`, move the old `chatgpt-archive/downloads`
directory to `dl/chatgpt`, `instagram-archive` to `dl/ig`, `x/downloads` to
`dl/x`, and `x/discovery` to `dl/x/discovery`. Move an existing `onefile`
directory to `dl/onefile`. Use the configured root as the destination if you
set `DL_ROOT`. X's state under `~/.local/state/x-archive` stays put.
`XDG_DATA_HOME` no longer selects either X output path; set `DL_ROOT` instead.

## Install

With a Chromium-based browser running with remote debugging on port 9222, `bootstrap/buildlib-tasks scripts/tasks.xsh run install` builds the production bundle and loads (or reloads) it in that browser over CDP — no manual steps. Otherwise, load the generated extension folder as an unpacked extension in a Chromium-based browser:

1. Open chrome://extensions and enable Developer mode.
2. Choose **Load unpacked** and select `dist/extension-suite` for a production build or `build/extension-suite` for a development build.
3. After replacing the folder's contents, reload the extension on the extensions page.

The generated folders are not checked into the repository. Each `vX.Y.Z` tag publishes a release on GitHub Releases with `extension-suite-<tag>.zip` (plus its SHA-256): download and unzip it, then choose **Load unpacked** on the `extension-suite` folder inside. The zip's manifest version and the build commit are stamped from the tag. To restore a previous release, download that release's zip and load its folder instead; the pinned extension ID is unchanged, so storage carries over. Building from source (`pnpm run dist`) still produces `dist/extension-suite` for development.

The unified extension's ID is pinned by a manifest key, so a CLI hot-load from its cache directory gets the same ID on every machine. Storage, IndexedDB archives, and external YouTube API callers from the old standalone extensions do not carry over automatically. Export X bookmarks to JSON before switching, and update external scripts with the new ID (`iollcidiekkhoepdpmghaihbjccfkhla`).

## Use

Click the toolbar icon to open the feature hub:

- **Allow Right-Click** enables or disables right-click restoration for the active tab.
- **Onefile** saves the active tab as a `.u.zip.html` file.
- **Hacker News Archive** appears on HN item pages and saves the full discussion as HTML.
- **Download thread** appears on X post pages and saves the thread as one HTML file. Sign in at x.com first.
- **Download profile** appears on X profiles and saves the posts X still lists as one HTML file.
- **ChatGPT Organizer** opens the review dashboard in a new tab. Sign in at chatgpt.com first.
- **YouTube Transcript** appears on YouTube pages and copies the transcript or SRT subtitles.
- **Save to Tansu** appears on web pages once a Tansu server is connected.
- **All settings** opens the transcript language and Tansu connection options.
