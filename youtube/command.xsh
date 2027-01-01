##! Download a public YouTube transcript.

use cli_args
use client
use download as media
use metadata

proc download(options: cli_args.Options) -> Result[Unit, Error] {
  let video = client.fetch(options)?
  let output = match options.format {
    cli_args.Markdown => metadata.markdown(video.details, video.text)?
    cli_args.Srt => video.srt
    cli_args.Json => {
      let transcript = {text: video.text, srt: video.srt, languageCode: video.languageCode}
      let payload = {videoId: options.id, metadata: video.details, transcript}
      json.encode(payload, pretty: true, ensure_ascii: false, field_order: ["videoId", "metadata", "transcript"])? + "\n"
    }
  }
  if let path = options.out {
    fp"{path}".write_atomic(output)
    eprint $path
  } else { io.write_stdout(output) }
}

## Run the transcript command and return its exit status.
export proc start(argv: List[Str]) -> Result[Int, Error] {
  if !argv.is_empty() and argv[0] == "download" { return media.start(argv[1..]) }
  let parsed = cli_args.parse(argv)
  if let Err(error) = parsed { eprint $error.message; return 2 }
  match parsed? {
    cli_args.Help => { io.write_stdout(cli_args.HELP) }
    cli_args.Version => { print "youtube-transcript-cli 0.1.0" }
    cli_args.Run(options) => {
      if let Err(error) = download(options) {
        eprint f"youtube-transcript failed: {error.message}"
        return match error {
          client.TranscriptError.Missing {..} => 3
          else => 1
        }
      }
    }
  }
  0
}
