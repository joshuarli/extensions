##! Render each suite icon at all manifest sizes with the Chromium rasterizer.

use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

let root = process.script_path()?.resolve()?.parent().parent()
let driver = root / "scripts/render-icons.mjs"
let sources = root.glob("extension-*/src/**/icon.svg")?
let sizes = [16, 32, 48, 128]
let jobs = [{svg: source.read_text()?, size: size} for source in sources for size in sizes]
let input = bytes.from_text(json.encode(jobs)?)
let command = process.command_argv("node", ["node", driver.display()], stdin: input, timeout: 2m)
let response = process.capture(command)?
guard response.status.ok else { eprint (response.stderr.decode_lossy()); exit 1 }
let images = json.decode(response.stdout.utf8()?)?.require(List[Str])?
guard images.len() == jobs.len() else { eprint "Incomplete icon render."; exit 1 }
for i in range(sources.len()) {
  let source = sources[i]
  for j in range(sizes.len()) {
    let png = images[i * sizes.len() + j].base64_decode()?
    (source.parent() / f"{sizes[j]}.png").write_atomic(png)?
  }
  print f"Rendered {source}"
}
