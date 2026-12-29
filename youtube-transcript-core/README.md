# YouTube transcript core

The YouTube Transcript suite feature and the native CLI reference tests use
this module for URL parsing, InnerTube caption discovery, transcript
and chapter parsing, SRT and Markdown formatting, and the Effect-based fetch
workflow.

Browser-specific code (page DOM reading, popup, settings, background messages)
stays in `extension-youtube-transcript`. The suite composes that feature like
every other `extension-*` package.

`fetchVideoTranscript({ url, language, fetchImpl })` returns the video id,
metadata, and transcript text/SRT. Network and parsing failures are typed
`CaptionFetchError` or `NoTranscriptError`; a caller-supplied `fetchImpl` makes
the workflow testable with fixtures.

`fetchTimedTranscript(videoId, language, fetchImpl)` returns the caption segments
with their times, the chapters, and the metadata, and fails when the chapters
cannot be loaded. `transcriptSections(segments, chapters)` splits the segments by
chapter before joining them into sentences, so no paragraph crosses a chapter.
