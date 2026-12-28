##! Convert Onefile archives between layouts.

use explode
use onefile_archive
use polyglot

## Rebuild an archive and return the output path.
export proc write(file: Path, out: Path, portable: Bool) -> Result[Path, Error] {
  let suffix = if portable { ".portable.html" } else { ".u.zip.html" }
  let target = out / (explode.name(file) + suffix)
  if path.absolute(target)? == path.absolute(file)? { fail "The archive already has that layout; choose another --out" }
  let archive = onefile_archive.read(file.read_bytes()?)?
  let module_file = module.path()
  if module_file == null { fail "Cannot locate Onefile loader" }
  let loader = (module_file.parent() / "loader.js").read_text()?
  let content = polyglot.build(archive, loader, portable)?
  out.mkdir()?
  target.write_atomic(content)?
  target
}
