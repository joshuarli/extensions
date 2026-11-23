# Instagram acquisition spike

`pnpm instagram spike --cdp-url http://127.0.0.1:9222 --sample ~/.local/share/instagram-spike/sample.tsv --out ~/.local/share/instagram-spike/ts` compares a read-only acquisition with a completed Python oracle. The oracle's `DONE` file must exist before the command connects to Helium. The command creates one tab, uses the existing signed-in browser context, and closes that tab when it finishes.

The sample is TSV with a `shortid` or `shortcode` column. Media files go in the output directory. The report is `~/.local/share/instagram-spike/report.md`; it includes scan membership and order, each sample post's media order, dimensions, audio, and duration. Media order compares source URL filenames without recording URLs. Duration uses ffmpeg’s final packet timestamp at microsecond precision. A difference or an unavailable comparison makes the verdict fail.

Requests are serial and spaced by at least two seconds. The spike blocks non-query POST requests and common write endpoints. It stops on a rate limit, login or security challenge, account warning, or unrecognized response, and does not retry. It needs `ffmpeg` on `PATH` for muxing and media inspection. Its outputs contain private archive content and belong outside the repository.
