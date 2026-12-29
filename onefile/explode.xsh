##! Export Onefile archives to a directory.

use onefile_archive

## Remove a recognized archive suffix from a filename.
export pure name(file: Path) -> Str {
  let base = file.name()
  for suffix in [".u.zip.html", ".portable.html", ".html"] {
    if base.ends_with(suffix) { return base[0..base.count_chars() - suffix.count_chars()] }
  }
  base
}

## Expand an archive into a directory and return its page path.
export proc write(file: Path, out: Path) -> Result[Path, Error] {
  let decoded = onefile_archive.read(file.read_bytes()?)?
  let base = name(file)
  let dir = out / base
  dir.mkdir()?
  let root = fs.open_root(dir)?
  let page = f"{base}.html"
  let relative_page: RelPath = fp"{page}".require()?
  root.write(relative_page, decoded.html)?
  for item in decoded.files {
    let normalized = item.name.replace("\\", with: "/")
    let parts = normalized.split("/")
    if normalized.starts_with("/") or "" in parts or "." in parts or ".." in parts { fail f"Refusing unsafe archive path: {item.name}" }
    let target: RelPath = fp"{normalized}".require()?
    let parent = fp"{normalized}".parent()
    if parent.display() != "." {
      let relative_parent: RelPath = parent.require()?
      root.mkdir(relative_parent, parents: true)?
    }
    root.write(target, item.data)?
  }
  dir / page
}
