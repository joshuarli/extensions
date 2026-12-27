##! Content-addressed media deduplication through hard links.

use archive_db
use control
use failures
use fsutil
use layout

## A downloadable media store rooted at one archive.
export type MediaStore = {root: Path, physical: Path}
type Identity = {inode: Str, fingerprint: Str, ownership: Str, size: Int}

pure is_outside(relative_path: Str) -> Bool {
  relative_path.starts_with("/") or relative_path == ".." or relative_path.starts_with("../")
}

proc components_abs(operand: Path) -> Result[List[Str], Error] {
  let text = path.absolute(operand)?.display()
  var parts: List[Str] = []
  for piece in text.split("/") {
    if piece != "" { parts += [piece] }
  }
  parts
}

## POSIX relative path between two absolute paths, as node:path.relative returns.
export proc relative_path(from_path: Path, to_path: Path) -> Result[Str, Error] {
  let from_parts = components_abs(from_path)?
  let to_parts = components_abs(to_path)?
  var common = 0
  while common < from_parts.len() and common < to_parts.len() and from_parts[common] == to_parts[common] {
    common += 1
  }
  var result: List[Str] = []
  for index in range(common, from_parts.len()) { result += [".."] }
  for index in range(common, to_parts.len()) { result += [to_parts[index]] }
  if result.is_empty() { "." } else { result.join("/") }
}

proc identify(path: Path) -> Result[Identity?, Error] {
  let found = match fs.stat(path, follow_symlinks: false) {
    Ok(meta) => meta
    Err(e) => {
      if fsutil.not_found(e) { return null }
      return Err(e)
    }
  }
  if found.kind != "file" or found.size == 0 { return null }
  let inode = f"{found.dev}:{found.ino}"
  let ownership = f"{found.mode}:{found.uid}:{found.gid}"
  let fingerprint = f"{inode}:{found.size}:{found.mtime_ns}:{ownership}"
  let out: Identity = {inode: inode, fingerprint: fingerprint, ownership: ownership, size: found.size}
  out
}

## Open a media store rooted at an archive directory.
export proc open_store(root: Path) -> Result[MediaStore, Error] {
  let absolute = path.absolute(root)?
  let physical = absolute.resolve()?
  let out: MediaStore = {root: absolute, physical: physical}
  out
}

proc uuid_v4() -> Result[Str, Error] {
  let data = random.secure_bytes(16)?
  let hex = data.hex()
  let variant = hex[12..13]
  let restored = match variant {
    "0" => "8"
    "1" => "9"
    "2" => "a"
    "3" => "b"
    "4" => "8"
    "5" => "9"
    "6" => "a"
    "7" => "b"
    "8" => "8"
    "9" => "9"
    "a" => "a"
    "b" => "b"
    "c" => "c"
    "d" => "d"
    "e" => "e"
    other => other
  }
  hex[..8] + "-" + hex[8..12] + "-4" + hex[13..16] + "-" + restored + hex[17..20] + "-" + hex[20..]
}

## Hard-link a file to an earlier indexed file with identical bytes, returning bytes saved.
export proc deduplicate(store: MediaStore, db: SqliteDb, path: Path, run_: control.Run) -> Result[Int, Error] {
  control.check(run_)?
  let key = relative_path(store.root, path)?
  if is_outside(key) { fail f"Media path is outside the Instagram archive: {path}" }
  let original = identify(path)?
  if original == null { return 0 }
  let original_value = original?
  let resolved_original = path.resolve()?
  if is_outside(relative_path(store.physical, resolved_original)?) {
    fail f"Media path resolves outside the Instagram archive: {path}"
  }
  var digest: Str? = archive_db.cached_digest(db, key, original_value.fingerprint)?
  if digest == null {
    control.check(run_)?
    digest = hash.digest_file(path, "sha256")?.hex()
    control.check(run_)?
  }
  let digest_value = digest ?? ""
  let after_hash = identify(path)?
  if after_hash == null or after_hash?.fingerprint != original_value.fingerprint {
    fail f"Media changed while hashing: {path}"
  }
  for match_row in archive_db.media_matches(db, digest_value, key)? {
    let match_path = model_text(match_row["path"])
    let match_fingerprint = model_text(match_row["fingerprint"])
    let candidate = store.root / (match_path ?? "")
    let candidate_key = relative_path(store.root, candidate)?
    if candidate_key != match_path or is_outside(candidate_key) { continue }
    let peer = identify(candidate)?
    if peer == null or peer?.fingerprint != match_fingerprint or peer?.ownership != original_value.ownership { continue }
    let resolved_candidate = candidate.resolve()?
    if is_outside(relative_path(store.physical, resolved_candidate)?) { continue }
    if peer?.inode == original_value.inode { break }
    let temporary = fp"{path}.dedup-{uuid_v4()?}.part"
    match try { fs.link(candidate, temporary)? } {
      Ok(_) => ()
      Err(e) => {
        if e.message.find("EXDEV") != null or e.message.find("Cross-device") != null
          or e.message.find("ENOTSUP") != null or e.message.find("EOPNOTSUPP") != null
          or e.message.find("not supported") != null {
          continue
        }
        Err(e)?
      }
    }
    let verified = match try {
      let temp_id = identify(temporary)?
      let path_id = identify(path)?
      if temp_id == null or temp_id?.fingerprint != peer?.fingerprint {
        fail f"Media changed before deduplication: {path}"
      }
      if path_id == null or path_id?.fingerprint != original_value.fingerprint {
        fail f"Media changed before deduplication: {path}"
      }
      temporary.rename(to: path, overwrite: true)?
    } {
      Ok(_) => Ok(())
      Err(e) => {
        let _ = fsutil.remove_if_exists(temporary)
        Err(e)
      }
    }
    verified?
    archive_db.index_media(db, key, digest_value, peer?.fingerprint ?? "")?
    return original_value.size
  }
  archive_db.index_media(db, key, digest_value, original_value.fingerprint)?
  0
}

pure model_text(value: Any) -> Str? {
  match value.require(Str) {
    Ok(found) => found
    Err(_) => null
  }
}

## Deduplicate every jpg and mp4 in every collection media directory.
export proc compact_media(db: SqliteDb, root: Path, media_dir: Str, run_: control.Run) -> Result[Map[Any], Error] {
  control.check(run_)?
  let store = open_store(root)?
  var paths: List[Path] = []
  for key in archive_db.list_collections(db)? {
    let dir = layout.collection_dir(root, key)
    let media = layout.prepare_media_dir(dir, media_dir)?
    for name in fsutil.list_files(media)? {
      if rx"(?i)\.(?:jpg|mp4)$".matches(name) { paths += [media / name] }
    }
  }
  var files = 0
  var bytes = 0
  for index in range(paths.len()) {
    let saved = deduplicate(store, db, paths[index], run_)?
    if saved > 0 {
      files += 1
      bytes += saved
    }
    control.progress(run_, "compact", index + 1, paths.len(), "")?
  }
  control.finish(run_, f"compacted {files} duplicate media files")?
  let out: Map[Any] = {files: files, bytes: bytes}
  out
}
