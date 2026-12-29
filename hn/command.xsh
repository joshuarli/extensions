##! Archive a public Hacker News discussion.

use cli_args
use client
use render
use thread

proc publish(path: Path, output: Str) {
  let stage = fs.temp_sibling(path)?
  tempdir dir at stage {
    let file = dir / "archive"
    file.write(output, mode: 0o600)
    file.hardlink(at: path)
  }
}

proc download(options: cli_args.Options) -> Result[Unit, Error] {
  let captured = render.timestamp(time.now())?
  let discussion = thread.collect(options.id, client.fetch)?
  let output = render.render_thread(discussion, captured, options.format == .Json)?
  if options.out == null {
    io.write_stdout(output)
  } else {
    let target = options.out?
    publish(fp"{target}", output)
    eprint $target
  }
}

## Run the command and return its exit status.
export proc start(argv: List[Str]) -> Result[Int, Error] {
  let parsed = cli_args.parse(argv)
  if let Err(error) = parsed { eprint $error.message; return 2 }
  match parsed? {
    cli_args.Help => { io.write_stdout(cli_args.HELP) }
    cli_args.Version => { print "hackernews-archive-cli 0.1.0" }
    cli_args.Run(options) => {
      if let Err(error) = download(options) {
        eprint f"hackernews-archive failed: {error.message}"
        return 1
      }
    }
  }
  0
}
