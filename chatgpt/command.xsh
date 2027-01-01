##! Validate ChatGPT download flags before starting the host.

use arguments
use listing
use media_size

type Option = {name: Str, value: Str, description: Str}
const DEFAULT_FIELD = "updated"

pure options() -> List[Option] {
  [
    Option(name: "since", value: "ISO", description: "only archive chats at or after this ISO-8601 timestamp"),
    Option(name: "until", value: "ISO", description: "only archive chats at or before this ISO-8601 timestamp"),
    Option(name: "time-field", value: "FIELD", description: f"created or updated (default: {DEFAULT_FIELD})"),
    Option(name: "out", value: "DIR", description: "downloads root (default: $DL_ROOT/chatgpt,\n                         or CHATGPT_ARCHIVE_DOWNLOADS)"),
    Option(name: "include-archived", value: "", description: "include the Archived section as well as active chats"),
    Option(name: "no-media", value: "", description: "do not download media referenced by conversations"),
    Option(name: "max-media-size", value: "SIZE", description: f"largest media file to save (default {media_size.DEFAULT_SIZE}; 0 disables).\n                         SIZE is bytes or B/KB/MB/GB, e.g. 16MB or 500KB.\n                         Oversized media stays in the records but is not written."),
    Option(name: "limit", value: "N", description: "write at most N new records in this run"),
    Option(name: "backend", value: "NAME", description: "helium (default) or bctl"),
    Option(name: "session", value: "NAME", description: "bctl session to launch or attach to (default: chatgpt-archive,\n                         or CHATGPT_ARCHIVE_SESSION)"),
    Option(name: "cdp-url", value: "URL", description: "attach to an existing CDP endpoint instead of launching\n                         Helium (http://127.0.0.1:9222) or a bctl session"),
  ]
}

## The public launcher includes an example. The direct CLI omits it.
export pure usage(with_example: Bool) -> Result[Str, Error] {
  let example = if with_example { "\nExample:\n  dl chatgpt download --limit 10 --no-media\n" } else { "" }
  var rows: List[Str] = []
  for option in options() {
    let label = "--" + option.name + (if option.value == "" { "" } else { " " + option.value })
    rows += ["  " + label + " ".repeat(23 - label.count_chars())? + option.description]
  }
  f"""dl chatgpt — download ChatGPT conversations to your machine

Usage:
  dl chatgpt download [options] [URL-or-id]
  dl chatgpt dedup [--out DIR]
{example}
A single chat can be downloaded directly, without listing the account:

  dl chatgpt 'https://chatgpt.com/c/<id>'
  dl chatgpt download https://chatgpt.com/c/<id> [--no-media] [--out DIR]

The direct form fetches only that conversation, appends it to the same
records.jsonl and downloads only its media. It does not list or checkpoint
the account, so a later full download still enumerates from scratch.
Dedup rebuilds the derived indexes from saved records offline; it does not
modify records.jsonl or connect to the browser.

Options:
{rows.join("\n")}
  --help, -h             show this help
  --version, -v          print the version

Browser and sign-in:
  The default backend attaches to Helium's debugging port on 127.0.0.1:9222.
  Start Helium with remote debugging enabled and sign in to chatgpt.com once
  in that browser. The run reuses an open https://chatgpt.com/* tab, or opens
  one if needed. Use --cdp-url to attach to another endpoint, or
  --backend bctl to use a dedicated session. ChatGPT traffic goes through
  that page; no cookies or access tokens are written to disk.

Timeframe:
  --since and --until are inclusive ISO-8601 timestamps compared against the
  field selected by --time-field (default: updated). A chat created before
  --since is still archived when its update time falls inside the range.
  The filter is applied to conversation metadata before full conversations
  are fetched.

Resume:
  Each account archives to DIR/chatgpt-<account-id>/: records.jsonl,
  media/, state.json and manifest.json. The records file is append-only: a
  rerun skips saved ids, appends missing ones and appends a new line for any
  chat updated since it was saved. state.json checkpoints the conversation
  lists, so a completed archive stops listing at the first page already
  covered by saved records. Use --limit for a timeboxed run and rerun to
  continue on any later day. manifest.json is rewritten at the end of every
  run from what was saved, including a stopped run.

  Press Ctrl-C once to stop after the current record or media file; saved
  data is kept and re-running resumes. Press it again to force exit. The
  interrupted run exits 130.

Media:
  Referenced images, files and other media are downloaded into the account's
  media/ folder and counted in manifest.json. Files already on disk are
  skipped; oversized files stay referenced in records.jsonl and are listed
  under media.oversized so a later run with a larger limit can fetch them.
  Downloads are best-effort: a missing library file, an expired link or a
  non-2xx body is reported as a failure without failing the archive. Use
  --no-media to skip media entirely. No cookies, tokens or headers are
  written to disk.
"""
}

proc output(values: Map[Str], host: Bool) -> Result[Str?, Error] {
  let override = values.get("out") ?? e"CHATGPT_ARCHIVE_DOWNLOADS" ?? ""
  if override != "" { return override }
  var root = e"DL_ROOT" ?? ""
  if root == "" {
    guard let home = e"HOME" else { return null }
    if host and home == "" { return null }
    root = f"{home}/.local/share/dl"
  }
  # Node resolved shared roots lexically. Offline dedup follows the directory on disk.
  if !host { return f"{root}/chatgpt" }
  let base = if root.starts_with("/") { fp"{root}" } else { fs.cwd()? / root }
  (base / "chatgpt").normalize().display()
}

## Parse the offline command for direct dispatch or the host.
export proc dedup_root(words: List[Str], host: Bool) -> Result[Str?, Error] {
  let parsed = arguments.parse(words, ["out"], [], max_positionals: 0)?
  output(parsed.values, host)
}

# Preserve the original spelling for Number() syntax outside safe decimal conversion.
pure record_limit(text: Str?) -> Result[Any, Error] {
  guard let value = text else { return null }
  if !rx"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$".matches(value) { return value }
  guard let number = value.parse_float() else { return value }
  if number > 9007199254740991.0 { return value }
  if number < 1.0 or number.floor().float() != number {
    fail f"--limit must be a positive integer, got \"{value}\"."
  }
  number.floor()
}

## Encode the download flags, preserving the timestamp strings for the manifest.
export proc download(words: List[Str]) -> Result[Str, Error] {
  let values = [option.name for option in options() if option.value != ""]
  let flags = [option.name for option in options() if option.value == ""]
  let parsed = arguments.parse(words, values, flags, max_positionals: 1)?
  let v = parsed.values
  let field = v.get("time-field") ?? DEFAULT_FIELD
  if field not in ["created", "updated"] {
    return json.encode({kind: "usage", message: f"--time-field must be \"created\" or \"updated\", got \"{field}\"."})?
  }
  let since = v.get("since") ?? null
  let end = v.get("until") ?? null
  let bounds = {since, until: end, sinceMs: listing.bound(since), untilMs: listing.bound(end)}
  let size = media_size.parse(v.get("max-media-size") ?? media_size.DEFAULT_SIZE)
  if let Err(e) = size {
    return json.encode({...bounds, kind: "value-error", message: e.message})?
  }
  let limit = record_limit(v.get("limit") ?? null)
  if let Err(e) = limit {
    return json.encode({...bounds, kind: "value-error", message: e.message})?
  }
  if parsed.positional.len() > 1 {
    return json.encode({kind: "usage", message: f"Unexpected argument: {parsed.positional[1]}"})?
  }
  let target = if parsed.positional.is_empty() { null } else { conversation_id(parsed.positional[0]) }
  if parsed.positional.len() == 1 and target == null {
    return json.encode({kind: "usage", message: f"Expected a chatgpt.com/c/ URL or a conversation id, got \"{parsed.positional[0]}\"."})?
  }
  json.encode({
    ...bounds, kind: "download", timeField: field, target: target,
    out: output(v, true)?, limit: limit?, maxMediaBytes: size?,
    includeArchived: "include-archived" in parsed.flags, noMedia: "no-media" in parsed.flags,
    backend: v.get("backend") ?? null, session: v.get("session") ?? null, cdpUrl: v.get("cdp-url") ?? null,
  })?
}

## Decode a conversation id from a chatgpt.com/c/ URL, or accept a bare id.
export pure conversation_id(text: Str) -> Str? {
  let path = if text.starts_with("https://chatgpt.com/") {
    text[20..].split("?")[0].split("#")[0]
  } else if text.starts_with("https://") or text.starts_with("http://") {
    return null
  } else {
    return if rx"^[A-Za-z0-9_-]+$".matches(text) { text } else { null }
  }
  let groups = rx"^(?:g/[^/]+/)?c/([^/]+)/?$".captures(path)
  if groups.len() != 2 { return null }
  let decoded = groups[1].percent_decode() ?? null
  if decoded == null or decoded == "" or "/" in decoded { return null }
  decoded
}
