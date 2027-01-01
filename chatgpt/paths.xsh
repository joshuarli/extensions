##! Where ChatGPT archives are kept.

## The downloads root for ChatGPT archives.
export proc downloads_root(out: Str?) -> Result[Path, Error] {
  if let value = out {
    if value != "" { return fp"{value}" }
  }
  let configured = e"CHATGPT_ARCHIVE_DOWNLOADS" ?? ""
  if configured != "" { return fp"{configured}" }
  let dl = e"DL_ROOT" ?? ""
  if dl != "" { return fp"{dl}/chatgpt" }
  let home = e"HOME" ?? ""
  fp"{home}/.local/share/dl/chatgpt"
}
