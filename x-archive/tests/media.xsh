use debug
use interruption
use media
use media_download
use status

test retains_positions_and_first_best_mp4 {
  let variants = [
    {content_type: "video/mp4", bitrate: 1.5, url: "low"},
    {content_type: "video/mp4", bitrate: 2.5, url: "first"},
    {content_type: "video/mp4", bitrate: 2.5, url: "second"},
    {content_type: "other", bitrate: 9.0, url: "other"},
  ]
  let items: List[Any] = [null, {type: "animated_gif", variants}, {type: "video", variants: []}]
  let quote = {media: [{type: "photo", url: "https://example.org/a.PNG?size=orig"}]}
  let result = media.plan({tweet_id: "../123", status: "available", media: items, quoted_tweet: quote})
  assert result.missing == 2
  assert result.jobs.len() == 2
  assert result.jobs[0].filename == "123_1.mp4"
  assert result.jobs[0].url == "first"
  assert result.jobs[1].filename == "123_quoted_0.png"
}

test counts_malformed_sources_and_ignores_unavailable_posts {
  let quote = {status: "unavailable", media: [null]}
  let result = media.plan({tweet_id: "42", status: "available", media: null, quoted_tweet: quote})
  assert result.jobs.is_empty() and result.missing == 1
  assert media.plan({status: "available", tweet_id: ""}).missing == 1
  assert media.plan({status: "unavailable", media: [null]}).missing == 0
}

proc jobs(count: Int) -> List[media.Job] {
  var out: List[media.Job] = []
  for i in range(count) {
    let planned = media.plan({tweet_id: f"{i}", status: "available", media: [{type: "photo", url: f"https://example.org/{i}.jpg"}]})
    out += planned.jobs
  }
  out
}

proc stubs(ctx: TestContext, binary: Str) -> List[Str] {
  let home = path.absolute(ctx.file)?.parent().parent()
  [binary, (home / "fixtures/media-publisher-stub.xsh").display()]
}

proc worker_stub(ctx: TestContext, binary: Str) -> List[Str] {
  let home = path.absolute(ctx.file)?.parent().parent()
  [binary, (home / "fixtures/media-worker-stub.xsh").display()]
}

test coordinates_workers_through_the_publisher { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let binary = e"DL_XSH"?
  let signals = interruption.open()?
  let summary = media_download.download(home.parent(), dir, jobs(5), 1000, signals, stubs(ctx, binary), worker_stub(ctx, binary))?
  assert summary.total == 5
  assert summary.downloaded == 5
  assert !summary.stopped
  assert summary.progress.len() == 5
  let filenames = [detail.filename for detail in summary.downloadedDetails] |> sort
  assert filenames == ["0_0.jpg", "1_0.jpg", "2_0.jpg", "3_0.jpg", "4_0.jpg"]
}

test a_stopped_batch_reports_stopped_with_partial_counts { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let binary = e"DL_XSH"?
  let signals = interruption.open()?
  interruption.stop(signals, "INT")?
  match media_download.download(home.parent(), dir, jobs(5), 1000, signals, stubs(ctx, binary), worker_stub(ctx, binary)) {
    Ok(summary) => {
      assert summary.stopped
      assert summary.total == 5
      assert summary.downloaded == 0
    }
    Err(e) => fail f"expected a stopped summary, got {e.message}"
  }
}

test builds_the_debug_report_shape { |ctx|
  let entries = [status.Entry(text: "one", at: "2026-01-01T00:00:00.000Z"), status.Entry(text: "two", at: "2026-01-01T00:00:01.000Z")]
  let report = debug.build("x-bookmarks-debug", "42", "bookmarks", "x-archive-cli 0.1.0", {collection: {reason: "complete"}, stats: {total_bookmarks: 2}}, null, ["Rendering failed: disk full"], entries, {Bookmarks: "qid-b", Likes: "qid-l"})?
  assert report["tool"] == "x-bookmarks-debug"
  assert report["account_id"] == "42"
  assert report["media"] == null
  assert report["failures"] == ["Rendering failed: disk full"]
  let encoded = json.encode(report)?
  let b_at = encoded.find("\"Bookmarks\"") ?? -1
  let l_at = encoded.find("\"Likes\"") ?? -1
  assert b_at >= 0 and b_at < l_at, encoded
  assert "\"queryId\":\"qid-b\"" in encoded, encoded
}
