use summary

test formats_the_self_summary_line {
  let item = summary.Summary(folder: "bookmarks", jsonFile: "posts.json", posts: 3, mediaTotal: 4, mediaDownloaded: 2, mediaFailed: 1, mediaSkipped: 1, archiveHtml: "archive.html", failures: ["Rendering failed: disk full"], collectionReason: "complete")
  assert summary.line("self", item) == "self → bookmarks/posts.json · 3 posts · media 2/4 downloaded (1 unavailable) (1 skipped: too large) · 1 failure(s) · collection: complete · archive.html"
  let plain = summary.Summary(folder: "-", jsonFile: "-", posts: 0, mediaTotal: 0, mediaDownloaded: 0, mediaFailed: 0, mediaSkipped: 0, archiveHtml: null, failures: [], collectionReason: "unknown")
  assert summary.line("self", plain) == "self → -/- · 0 posts · media 0/0 downloaded · collection: unknown"
}

test formats_lists_and_failure_blocks {
  assert summary.lists_line("social-2026-11-25", 2, 3, "Following:complete, Followers:complete") == "social-2026-11-25/following.json 2 users · followers.json 3 users · Following:complete, Followers:complete"
  assert summary.failures_block(["Rendering failed: disk full", "second"]) == "x completed with failures:\n  Rendering failed: disk full\n  second"
}
