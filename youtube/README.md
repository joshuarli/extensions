# YouTube downloads

`dl <youtube-url>` saves a public video, its audio, or a playlist. It needs
`ffmpeg` on `PATH`. It does not sign in or read cookies.

```sh
dl 'https://www.youtube.com/watch?v=VIDEO_ID'                 # MP4, up to 1080p
dl 'https://youtu.be/VIDEO_ID' --audio                        # best audio, .webm or .m4a
dl 'https://www.youtube.com/playlist?list=LIST_ID' --audio    # numbered files in a folder
dl 'https://youtu.be/VIDEO_ID' --transcript --format=srt      # see the transcript guide
```

`dl youtube download --help` lists the options. `dl youtube <url>` still prints
the [transcript](../youtube-transcript-cli/README.md).

Streams are copied, not re-encoded. The best stream is chosen by resolution,
then frame rate, HDR and codec (AV1, VP9, H.264), as yt-dlp does, so the MP4
often holds AV1 and Opus. Resolution is YouTube's label, which measures the
short side of a vertical video. Audio is the original language, not a dub.

An interrupted run leaves a hidden `.VIDEO_ID.download` folder beside the
output, and the next run continues from it. A video whose file already exists
is skipped, even if the title has changed.

## How it reads YouTube

1. The web player supplies a visitor session and the publish date. The `next`
   endpoint supplies chapters.
2. The visionOS player supplies plain stream addresses.
3. When that player calls a video unplayable, as it does for videos made for
   kids, the TV player is used. Its addresses carry a JavaScript challenge.
   Node solves it with yt-dlp's [EJS](https://github.com/yt-dlp/ejs) scripts,
   which are downloaded once, checked against a pinned SHA-256, and cached in
   `~/.cache/dl`. Node runs with `--permission`, without file access.

`run_js` in [solver.xsh](solver.xsh) is the only place that starts Node.

YouTube refuses stream addresses until an advertisement before the video could
have been skipped, so the download waits that long.

Live streams, private, paid and age-restricted videos are not supported. When
YouTube changes its players, compare the client versions in
[player.xsh](player.xsh) and the EJS pin with the current yt-dlp release.
