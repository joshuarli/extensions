##! Convert Onefile archives between layouts.

use explode
use onefile_archive
use polyglot

## Read the JSON string emitted by scripts/assets.xsh.
export proc source(name: Str) -> Result[Str, Error] {
  let module_file = module.path()
  if module_file == null { fail "Cannot locate Onefile loader" }
  let assets = module_file.parent().parent() / "lib/generated/assets.ts"
  let prefix = "export const ONEFILE_" + name + "_SOURCE = "
  for line in assets.read_text()?.lines() {
    if line.starts_with(prefix) and line.ends_with(";") {
      return json.decode(line[prefix.count_chars()..line.count_chars() - 1])?.require(Str)?
    }
  }
  fail "Missing Onefile source in generated assets"
}

## Rebuild an archive and return the output path.
export proc write(file: Path, out: Path, portable: Bool) -> Result[Path, Error] {
  let suffix = if portable { ".portable.html" } else { ".u.zip.html" }
  let target = out / (explode.name(file) + suffix)
  if path.absolute(target)? == path.absolute(file)? { fail "The archive already has that layout; choose another --out" }
  let archive = onefile_archive.read(file.read_bytes()?)?
  let loader = source("LOADER")?
  let content = polyglot.build(archive, loader, portable)?
  out.mkdir()?
  target.write_atomic(content)?
  target
}
