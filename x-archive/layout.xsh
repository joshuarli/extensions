##! Dated collection exports under a single account directory.

## The kind determines the prefix on each dated export.
export enum Kind: Str { Bookmarks = "bookmarks", Likes = "likes", Social = "social" }

proc account(root: Path, handle: Str) -> Result[RelPath, Error] {
  if !rx"^[a-zA-Z0-9_]+$".matches(handle) { fail "Invalid archive handle." }
  let path = root / handle
  if path.exists(follow_symlinks: false)? and fs.stat(path)?.kind != "dir" {
    fail f"Expected an account directory at {path}."
  }
  fp"{handle}".require(RelPath)?
}

## Check every destination before moving any of the legacy daily exports.
export proc migrate(dir: Path, handle: Str) -> Result[Int, Error] {
  let parent = account(dir, handle)?
  if !dir.exists()? { return 0 }
  let root = fs.open_root(dir)?
  var names: List[Str] = []
  for entry in fs.children(dir, ordered: true)? {
    let name = entry.name
    continue when entry.kind != "dir" or !rx"^(bookmarks|likes|social)-[0-9]{4}-[0-9]{2}-[0-9]{2}$".matches(name)
    let destination: RelPath = fp"{handle}/{name}".require()?
    if root.exists(destination, follow_symlinks: false)? {
      fail f"Cannot move {name} under @{handle}: {dir / handle / name} already exists."
    }
    names += [name]
  }
  return 0 if names.is_empty()
  root.mkdir(parent, parents: true)?
  for name in names {
    let source: RelPath = fp"{name}".require()?
    let destination: RelPath = fp"{handle}/{name}".require()?
    root.rename(from: source, to: destination)?
  }
  names.len()
}

## Use UTC even when the calendar day differs on the host.
export proc folder(dir: Path, handle: Str, kind: Kind, ms: Int) -> Result[Str, Error] {
  let _ = account(dir, handle)?
  let day = time.format_ms(ms, "%Y-%m-%d", utc: true)?
  let name = f"{handle}/{kind}-{day}"
  let path = dir / name
  if path.exists(follow_symlinks: false)? and fs.stat(path)?.kind != "dir" {
    fail f"Expected an archive directory at {path}."
  }
  if kind != Social {
    dir.mkdir()?
    let root = fs.open_root(dir)?
    let relative: RelPath = fp"{name}".require()?
    root.mkdir(relative, parents: true)?
  }
  name
}
