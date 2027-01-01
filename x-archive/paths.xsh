##! Where X archives and their local state are kept.

## The downloads root for X archives.
export proc downloads_root(out: Str?) -> Result[Path, Error] {
  if let value = out {
    if value != "" { return fp"{value}" }
  }
  let configured = e"X_ARCHIVE_DOWNLOADS" ?? ""
  if configured != "" { return fp"{configured}" }
  let dl = e"DL_ROOT" ?? ""
  if dl != "" { return fp"{dl}/x" }
  let home = e"HOME" ?? ""
  fp"{home}/.local/share/dl/x"
}

proc state_root() -> Result[Path, Error] {
  let configured = e"X_ARCHIVE_STATE" ?? ""
  if configured != "" { return fp"{configured}/x-archive" }
  let xdg = e"XDG_STATE_HOME" ?? ""
  if xdg != "" { return fp"{xdg}/x-archive" }
  let home = e"HOME" ?? ""
  fp"{home}/.local/state/x-archive"
}

## The local collection database path for one account and kind.
export proc store_path(user_id: Str, kind: Str) -> Result[Path, Error] {
  let root = state_root()?
  root / "stores" / user_id / f"{kind}.db"
}
