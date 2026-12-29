##! Debug report written beside each finished self archive.

use collation
use media_download
use status

## Captured operation query ids by operation name.
export type QueryIds = Map[Str]

proc credentials(ids: QueryIds) -> Result[Map[Any], Error] {
  var ordered: List[Str] = []
  for key in ids.keys() {
    var at = ordered.len()
    var placed = false
    for i, existing in ordered {
      if !placed and collation.compare(key, existing)? < 0 { at = i; placed = true }
    }
    ordered = ordered[..at] + [key] + ordered[at..]
  }
  var out: Map[Any] = {}
  for operation in ordered {
    out[operation] = {queryId: ids[operation] ?? "", features: null, field_toggles_present: false, authorization_present: false, client_uuid_present: false, transaction_id_present: false}
  }
  out
}

## Build the debug report for one finished collection export.
export proc build(tool_name: Str, account_id: Str, export_folder: Str, extension_version: Str, archive: Any, media: media_download.Summary?, failures: List[Str], entries: List[status.Entry], ids: QueryIds) -> Result[Map[Any], Error] {
  var media_value: Any = null
  if let found = media {
    media_value = {total: found.total, downloaded: found.downloaded, stopped: found.stopped, failed: found.failed, skipped: found.skipped}
  }
  var log: List[Any] = []
  var start = if entries.len() > 40 { entries.len() - 40 } else { 0 }
  for i, entry in entries {
    if i >= start { log += [{text: entry.text, at: entry.at}] }
  }
  Ok({
    tool: tool_name,
    exported_at: time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)?,
    extension_version: extension_version,
    account_id: account_id,
    requested_profile: null,
    export_folder: export_folder,
    stored_target: null,
    last_capture: null,
    unmatched_operations: [],
    credentials: credentials(ids)?,
    profile: json.get(archive, ["profile"], null),
    collection: json.get(archive, ["collection"], null),
    stats: json.get(archive, ["stats"], null),
    archive_meta: archive,
    media: media_value,
    last_error: null,
    failures: failures,
    status_log: log,
    privacy_note: "No authorization headers, cookies, or CSRF tokens are included. Query IDs and client feature flags are public X web-app configuration, included for shape-drift debugging.",
  })
}
