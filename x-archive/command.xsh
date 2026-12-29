##! Parse self, mixed-target and social list commands.

use arguments
use media_size

type Option = {name: Str, value: Str, lists: Bool, description: Str}

pure options() -> List[Option] {
  [
    Option(name: "export-only", value: "", lists: false, description: "skip collection; rebuild JSON and HTML from saved data. For\nprofiles nothing is downloaded; self still fetches missing media"),
    Option(name: "collect-only", value: "", lists: false, description: "collect only; do not export"),
    Option(name: "single-file", value: "", lists: false, description: "also write DIR/<handle>/<handle>.html: the whole profile with its\npictures in one file (videos link to X). With --export-only or\n--offline it holds only the pictures already on disk"),
    Option(name: "no-context", value: "", lists: false, description: "skip fetching the posts that archived replies answer (saves time on large backfills)"),
    Option(name: "history", value: "MONTHS", lists: false, description: "also search X for profile posts its feeds left out, newest\nmonth first: all, YYYY-MM or YYYY-MM..YYYY-MM. Finished months\nare not searched again"),
    Option(name: "out", value: "DIR", lists: true, description: "downloads root (default: $DL_ROOT/x, or X_ARCHIVE_DOWNLOADS).\nBookmarks, likes and social export under DIR/<your-handle>/;\na profile exports to DIR/<handle> and is updated in place"),
    Option(name: "no-render", value: "", lists: false, description: "skip rendering archive.html"),
    Option(name: "offline", value: "", lists: false, description: "render from saved files only; --export-only is always offline"),
    Option(name: "max-media-size", value: "SIZE", lists: false, description: f"largest media file to save (default {media_size.DEFAULT_SIZE}; 0 disables the limit).\nSIZE is bytes or a B/K/M/G suffix, e.g. 16MB or 500KB.\nOversized media stays in the archive data but is not written\nto disk; if its size is unknown it is discarded once the\npartial download passes the limit."),
    Option(name: "backend", value: "NAME", lists: true, description: "helium (default) or bctl — see \"bctl\" below"),
    Option(name: "session", value: "NAME", lists: true, description: "bctl session to launch or attach to (default: xarchive,\nor X_ARCHIVE_SESSION)"),
    Option(name: "cdp-url", value: "URL", lists: true, description: "attach to an existing CDP endpoint instead of launching\nhelium (http://127.0.0.1:9222) or a bctl session\n(X_ARCHIVE_CDP_URL)"),
  ]
}

## Render the same option definitions used for parsing.
export pure usage(template: Str) -> Result[Str, Error] {
  var rows: List[Str] = []
  for option in options() {
    let label = "  --" + option.name + (if option.value == "" { "" } else { " " + option.value })
    let width = label.count_chars()
    let padding = if width < 18 { " ".repeat(18 - width)? } else { "\n                  " }
    rows += [label + padding + option.description.replace("\n", with: "\n                  ")]
  }
  template.replace("{options}", with: rows.join("\n"))
}

## Only collection commands require the host.
export enum Parsed { Help, Version, Run(Str) }

pure batches(targets: List[Str]) -> List[Any] {
  var result: List[Any] = []
  var profiles: List[Str] = []
  var position = 0
  for target in targets {
    position += 1
    if target == "self" {
      if !profiles.is_empty() { result += [profiles]; profiles = [] }
      result += [{self: f"[{position}/{targets.len()}] self"}]
    } else {
      profiles += [target]
    }
  }
  if !profiles.is_empty() { result += [profiles] }
  result
}

## Preserve the original order of targets and the order of forwarded profile options.
export pure parse(words: List[Str], usage: Str) -> Result[Parsed, Error] {
  let name = if words.is_empty() { "" } else { words[0] }
  if name in ["", "-h", "--help"] { return Help }
  if name in ["-v", "--version"] { return Version }
  if name not in ["download", "lists"] { fail f"Unknown command \"{name}\".\n\n{usage}" }
  if "-h" in words or "--help" in words { return Help }
  let lists = name == "lists"
  let allowed = [opt for opt in options() if !lists or opt.lists]
  let values = [opt.name for opt in allowed if opt.value != ""]
  let flags_allowed = [opt.name for opt in allowed if opt.value == ""]
  let parsed = arguments.parse(words[1..], values, flags_allowed, max_positionals: if lists { 0 } else { words.len() })?
  let targets = parsed.positional
  let flags = parsed.flags
  let v = parsed.values
  if !lists and targets.is_empty() { fail f"download needs at least one target: self, @handle, or a profile URL.\n\n{usage}" }
  if "export-only" in flags and "collect-only" in flags { fail f"--export-only and --collect-only are mutually exclusive.\n\n{usage}" }
  if "single-file" in flags and ("self" in targets or "collect-only" in flags) {
    fail f"--single-file works only when exporting profiles, not with self or --collect-only.\n\n{usage}"
  }
  if "history" in v and "self" in targets { fail f"--history works only with profiles, not with self.\n\n{usage}" }
  let size = media_size.parse(v.get("max-media-size") ?? media_size.DEFAULT_SIZE)
  if let Err(e) = size { fail f"{e.message}\n\n{usage}" }
  let action = if "export-only" in flags { "export" } else if "collect-only" in flags { "collect" } else { "download" }
  let forwarded = if lists { [] } else { [f"--{flag}" for flag in flags] + [f"--{key}={v[key]}" for key in parsed.value_names] }
  Run(json.encode({
    kind: name, batches: batches(targets), profileOptions: forwarded, action, render: !lists and "no-render" not in flags,
    maxMediaBytes: size?, out: v.get("out") ?? null, backend: v.get("backend") ?? null,
    session: v.get("session") ?? null, cdpUrl: v.get("cdp-url") ?? null,
  })?)
}
