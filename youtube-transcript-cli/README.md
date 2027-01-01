# YouTube transcript CLI

Fetch a YouTube transcript from the terminal with the native [XSH command](../youtube/main.xsh). Its tests compare output with the browser core.

```sh
pnpm dl youtube "https://www.youtube.com/watch?v=VIDEO_ID"
pnpm dl youtube "https://youtu.be/VIDEO_ID" --language=fr --format=srt
pnpm dl youtube "https://www.youtube.com/watch?v=VIDEO_ID" --format=json --out=transcript.json
```

`--format` is `markdown` (default, transcript with YAML frontmatter), `srt`, or
`json` (video id, metadata, text, and SRT). `--out` writes to a file instead of
stdout. `--language` selects a preferred caption language; leave it unset to
use YouTube's default.

A script can tell missing captions from a refused or failed request by the exit
status: 3 means that YouTube plays the video and lists no captions, 1 is any
other failure, and 2 is a wrong argument.

The CLI uses YouTube's public `player`/`next`/caption endpoints directly over
HTTPS. It needs no browser, CDP endpoint, or extension. It does not sign in or
read cookies, so it can only read captions those endpoints expose publicly.

Caption downloads require a YouTube subdomain on the default HTTPS port, with
no embedded credentials. The CLI rejects redirects and tries the next available
track when a caption request fails. The browser and CLI tests compare Markdown
and SRT byte for byte and compare JSON after parsing because object key order
can differ.

The CLI stages output beside the destination and replaces the file atomically.
A symlink at the destination is replaced. Its target stays untouched. Ctrl-C
cancels the fetch and the shell reports 130. A second Ctrl-C can force termination
before cleanup finishes.
