##! Terminal summaries for collection and social list runs.

## One bookmark or like archive outcome.
export type Summary = {folder: Str, jsonFile: Str, posts: Int, mediaTotal: Int, mediaDownloaded: Int, mediaFailed: Int, mediaSkipped: Int, archiveHtml: Str?, failures: List[Str], collectionReason: Str}

## The line printed for one finished self archive.
export pure line(label: Str, summary: Summary) -> Str {
  let html = if summary.archiveHtml != null { " · archive.html" } else { "" }
  let failed = if summary.mediaFailed > 0 { f" ({summary.mediaFailed} unavailable)" } else { "" }
  let skipped = if summary.mediaSkipped > 0 { f" ({summary.mediaSkipped} skipped: too large)" } else { "" }
  let failures = if !summary.failures.is_empty() { f" · {summary.failures.len()} failure(s)" } else { "" }
  f"{label} → {summary.folder}/{summary.jsonFile} · {summary.posts} posts · media {summary.mediaDownloaded}/{summary.mediaTotal} downloaded{failed}{skipped}{failures} · collection: {summary.collectionReason}{html}"
}

## The stdout line printed for one social list run.
export pure lists_line(folder: Str, following: Int, followers: Int, reason: Str) -> Str {
  f"{folder}/following.json {following} users · followers.json {followers} users · {reason}"
}

## The closing block for non-fatal self failures.
export pure failures_block(failures: List[Str]) -> Str {
  "x completed with failures:\n" + ["  " + failure for failure in failures].join("\n")
}
