use cli_args
use client
use command

const PLAYER = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"
const NEXT = "https://www.youtube.com/youtubei/v1/next?prettyPrint=false"
const CAPTION = "https://www.youtube.com/api/timedtext?v=id"
const LINK = "https://youtu.be/id"

test video_links_and_flags {
  for input in [LINK, "https://m.youtube.com/watch?v=%69d&v=other", "https://youtube.com/shorts/id/"] {
    let parsed = cli_args.parse([input, "--language=fr", "--format=srt", "--out", "test.srt"])?
    if let .Run(options) = parsed {
      assert options.id == "id"
      assert options.url == input
      assert options.language == "fr"
      assert options.format == .Srt
      assert options.out == "test.srt"
    } else { fail "expected transcript options" }
  }
  for argv in [["https://youtube.com.example.org/watch?v=x"], [LINK, "--format=txt"], [LINK, "--out"], [LINK, "--out=x", "--out=y"], [LINK, LINK]] {
    assert cli_args.parse(argv) is Err(_)
  }
  assert command.start(["https://www.youtube.com/"])? == 1
}

test reject_foreign_caption_urls {
  assert client.caption_url(CAPTION)
  for url in ["file:///tmp/data", "http://www.youtube.com/a", "https://www.youtube.com:81/a", "https://user@www.youtube.com/a", "https://www.youtube.com.evil.test/a", "https://youtube.com/a"] {
    assert !client.caption_url(url)
  }
}

type Header = {name: Str, value: Str}
type Response = {status: Int, reason: Str, headers: List[Header], url: Str, effective_url: Str, redirect_count: Int, body: Bytes, bytes: Int, truncated: Bool}
pure response(url: Str, data: Str) -> Response {
  let body = bytes.from_text(data)
  Response(status: 200, reason: "OK", headers: [Header(name: "content-type", value: "text/plain")], url:, effective_url: url, redirect_count: 0, body:, bytes: body.len(), truncated: false)
}

test transcript_formats_from_recorded_responses { |ctx|
  let dir = test.temp_dir(ctx, name: "youtube")?
  let player = response(PLAYER, p"fixtures/player.json".read_text()?)
  for format in ["markdown", "json", "srt"] {
    test.mock(ctx, "net.request", {url: PLAYER}, Ok(player))
    test.mock(ctx, "net.request", {url: NEXT}, Ok(response(NEXT, "{}")))
    test.mock(ctx, "net.request", {url: PLAYER}, Ok(player))
    test.mock(ctx, "net.request", {url: CAPTION}, Ok(response(CAPTION, p"fixtures/caption.xml".read_text()?)))
    let file = dir / format
    file.write("previous")
    assert command.start([LINK, "--language=fr", "--format", format, "--out", file.display()])? == 0
  }
  let _ = run.text node tests/transcript-reference.ts $dir
}

test exit_status_separates_missing_captions_from_refusals { |ctx|
  let plays = "{\"playabilityStatus\": {\"status\": \"OK\"}}"
  let refuses = "{\"playabilityStatus\": {\"status\": \"LOGIN_REQUIRED\", \"reason\": \"Sign in to confirm\"}}"
  for {answers, code} in [{answers: [plays, plays, refuses], code: 3}, {answers: [refuses, refuses, refuses], code: 1}, {answers: ["{}", "{}", "{}"], code: 1}] {
    for answer in answers { test.mock(ctx, "net.request", {url: PLAYER}, Ok(response(PLAYER, answer))) }
    assert command.start([LINK])? == code
  }
  for _ in range(3) { test.mock(ctx, "net.request", {url: PLAYER}, Ok(response(PLAYER, refuses))) }
  if let .Run(options) = cli_args.parse([LINK])? {
    match client.fetch(options) {
      Err(error) => { assert "YouTube answered: Sign in to confirm" in error.message }
      Ok(_) => { fail "expected a refusal" }
    }
  }
}

test prefers_a_second_player_track_and_falls_back_when_unavailable { |ctx|
  let raw = p"fixtures/player.json".read_text()?
  let alternate = "https://www.youtube.com/api/timedtext?v=alternate"
  let dir = test.temp_dir(ctx, name: "alternate")?
  for xml in ["<text start=\"1\">Updated</text>", ""] {
    test.mock(ctx, "net.request", {url: PLAYER}, Ok(response(PLAYER, "{}")))
    test.mock(ctx, "net.request", {url: PLAYER}, Ok(response(PLAYER, raw)))
    test.mock(ctx, "net.request", {url: NEXT}, Ok(response(NEXT, "{}")))
    test.mock(ctx, "net.request", {url: PLAYER}, Ok(response(PLAYER, raw.replace(CAPTION, with: alternate))))
    test.mock(ctx, "net.request", {url: CAPTION}, Ok(response(CAPTION, p"fixtures/caption.xml".read_text()?)))
    test.mock(ctx, "net.request", {url: alternate}, Ok(response(alternate, xml)))
    let file = dir / "transcript"
    assert command.start([LINK, "--out", file.display()])? == 0
    let expected = if xml == "" { "Bonjour & salut." } else { "Updated" }
    assert expected in file.read_text()?
  }
}

test entry_cleans_up_and_dies_by_signal { |ctx|
  let dir = test.temp_dir(ctx, name: "interrupt")?
  (dir / "main.xsh").write(p"main.xsh".read_text()?)
  (dir / "command.xsh").write("""##! Inject a signal during staging.
## Signal the test child while it owns an incomplete file.
export proc start(argv: List[Str]) -> Result[Int, Error] {
  tempdir dir at p"stage" {
    (dir / "file").write("not complete")
    process.kill(process.current_pid()?, argv[0])
    time.sleep(1s)
    (dir / "file").rename(to: p"published")
  }
  0
}
""")
  let binary = e"DL_XSH"?
  for {signal, number} in [{signal: "INT", number: 2}, {signal: "TERM", number: 15}] {
    let child = process.capture(process.command_argv(binary, [binary, "main.xsh", "--", signal], cwd: dir))?
    assert child.status.signaled(), child.stderr.decode_lossy()
    assert child.status.signal_number()? == number
    assert "Stopping. Run the command again to continue." in child.stderr.decode_lossy()
    assert !(dir / "stage").exists()?
    assert !(dir / "published").exists()?
  }
}

test captured_video_matches_full_subtitles { |ctx|
  let dir = test.temp_dir(ctx, name: "captured")?
  let fixtures = p"../extension-youtube-transcript/test/fixtures"
  let compressed = (fixtures / "UH6HCSNs7Os-innertube.json.gz").read_bytes()?
  let data = json.decode(compression.decompress(compressed, .Gzip, 4000000)?.decode_lossy())?
  let raw = json.get(data, ["playerResponse"], null)
  let track = json.get(raw, ["captions", "playerCaptionsTracklistRenderer", "captionTracks", 0, "baseUrl"], null).require(Str)?
  let player = response(PLAYER, json.encode(raw)?)
  test.mock(ctx, "net.request", {url: PLAYER}, Ok(player))
  test.mock(ctx, "net.request", {url: NEXT}, Ok(response(NEXT, "{}")))
  test.mock(ctx, "net.request", {url: PLAYER}, Ok(player))
  test.mock(ctx, "net.request", {url: track}, Ok(response(track, (fixtures / "UH6HCSNs7Os-caption.xml").read_text()?)))
  let file = dir / "transcript.srt"
  assert command.start(["https://www.youtube.com/watch?v=UH6HCSNs7Os", "--format=srt", "--out", file.display()])? == 0
  assert file.read_text()? == (fixtures / "UH6HCSNs7Os-transcript.srt").read_text()?
}
