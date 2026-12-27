##! Collection folder layout and legacy media-directory migration.

use fsutil

const DEFAULT_MEDIA_DIRECTORY = "media"
const LEGACY_MEDIA_DIRECTORY = "images"
## The collection key suffix of a saved collection.
export const SAVED_SUFFIX = "-saved"
## The collection key suffix of a tagged collection.
export const TAGGED_SUFFIX = "-tagged"
## The collection key of the signed-in account's saved posts.
export const SIGNED_IN_SAVED_KEY = "account-saved"

## Join a relative path with forward slashes below a base path.
export pure join_rel(base: Path, rel: Str) -> Path {
  var out = base
  for part in rel.split("/") {
    if part != "" { out = out / part }
  }
  out
}

## The folder holding one collection.
export pure collection_dir(root: Path, key: Str) -> Path { fp"{root}/@{key}" }

## The media directory of a collection, moving the legacy images folder once.
export proc prepare_media_dir(dir: Path, media_dir: Str) -> Result[Path, Error] {
  let destination = join_rel(dir, media_dir)
  if media_dir != DEFAULT_MEDIA_DIRECTORY { return destination }
  let legacy = dir / LEGACY_MEDIA_DIRECTORY
  if !(fsutil.exists(legacy)?) { return destination }
  if fsutil.exists(destination)? {
    fail f"Both media folders exist. Resolve the conflict before continuing: {legacy} and {destination}"
  }
  let dirs = fsutil.list_dirs(dir)?
  if !(LEGACY_MEDIA_DIRECTORY in dirs) {
    fail f"Expected a media directory at {legacy}"
  }
  legacy.rename(to: destination)?
  destination
}

## Resolve a target name and kind into its collection key.
export proc collection_target(target: Str?, kind: Str) -> Result[Map[Any], Error] {
  var username = target ?? ""
  if username.starts_with("@") { username = username[1..] }
  if kind == "saved" {
    let key = if username == "" { SIGNED_IN_SAVED_KEY } else { username + SAVED_SUFFIX }
    let out: Map[Any] = {key: key, kind: kind, username: if username == "" { null } else { username }}
    return out
  }
  fail "A profile target is required; use @username." if username == ""
  let key = if kind == "tagged" { username + TAGGED_SUFFIX } else { username }
  let out: Map[Any] = {key: key, kind: kind, username: username}
  out
}

## Recover the target of one stored collection.
export pure stored_target(key: Str, kind: Str) -> Map[Any] {
  if kind == "saved" {
    let username = if key == SIGNED_IN_SAVED_KEY { null } else {
      if key.byte_len() >= SAVED_SUFFIX.byte_len() { key[..key.byte_len() - SAVED_SUFFIX.byte_len()] } else { "" }
    }
    let out: Map[Any] = {key: key, kind: kind, username: username}
    return out
  }
  let username = if kind == "tagged" {
    if key.byte_len() >= TAGGED_SUFFIX.byte_len() { key[..key.byte_len() - TAGGED_SUFFIX.byte_len()] } else { "" }
  } else { key }
  let out: Map[Any] = {key: key, kind: kind, username: username}
  out
}
