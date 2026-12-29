use client
use command
use render

test publishes_once_with_private_permissions { |ctx|
  let dir = test.temp_dir(ctx, name: "publish")?
  let target = dir / "archive.json"
  let url = "https://hacker-news.firebaseio.com/v0/item/7.json"
  let data = bytes.from_text("""{"id":7,"type":"story"}""")
  let response = {status: 200, reason: "OK", bytes: data.len(), headers: [{name: "content-type", value: "application/json"}], url: url, effective_url: url, redirect_count: 0, body: data, truncated: false}
  let argv = ["https://news.ycombinator.com/item?id=7", "--out", target.display(), "--format=json"]
  for code in [0, 1] {
    test.mock(ctx, "net.request_many", {pool: "hn"}, Ok([Ok(response)]))
    assert command.start(argv)? == code
    assert fs.stat(target)?.mode == 0o100600
    if code == 0 {
      assert json.read(target)?.require(Map[Any])?["rootId"] == 7
      target.write("existing")
    }
  }
  assert target.read_text()? == "existing"
  assert (fs.children(dir)? |> collect()).len() == 1
}

test unsafe_markup_and_unbalanced_elements {
  assert render.body("<p>first<p><pre><code>code</code></pre><i>last") == "<p>first</p><p></p><pre><code>code</code></pre><i>last</i>"
  assert render.body("<a href='https:&#x2F;&#x2F;example.com'>link") == "<a href=\"https://example.com/\" rel=\"noreferrer\">link</a>"
  for url in ["javascript&#58;alert(1)", "https://user@example.com/", "file:///etc"] {
    assert "<a " not in render.body(f"<a href='{url}'>link</a>")
  }
  assert client.fetch([1], 0) is Err(_)
}

test transient_batch_failure_preserves_successes_and_rank { |ctx|
  let url = "https://hacker-news.firebaseio.com/v0/item/7.json"
  let headers = [{name: "content-type", value: "application/json"}]
  let first = {status: 200, reason: "OK", bytes: 23, headers, url, effective_url: url, redirect_count: 0, body: b"{\"id\":7,\"type\":\"story\"}", truncated: false}
  let second = {status: 200, reason: "OK", bytes: 23, headers, url, effective_url: url, redirect_count: 0, body: b"{\"id\":8,\"type\":\"story\"}", truncated: false}
  let busy = {status: 503, reason: "Busy", bytes: 0, headers, url, effective_url: url, redirect_count: 0, body: b"", truncated: false}
  test.mock(ctx, "net.request_many", {pool: "hn"}, Ok([Ok(busy), Ok(second)]))
  test.mock(ctx, "net.request_many", {pool: "hn"}, Ok([Ok(first)]))
  let items = client.fetch([7, 8], time.monotonic()? + 5000000000)?
  assert [item.id for item in items] == [7, 8]
}

test missing_child_does_not_publish { |ctx|
  let dir = test.temp_dir(ctx, name: "incomplete")?
  let url = "https://hacker-news.firebaseio.com/v0/item/7.json"
  let headers = [{name: "content-type", value: "application/json"}]
  let data = bytes.from_text("""{"id":7,"type":"story","kids":[8]}""")
  let first = {status: 200, reason: "OK", bytes: data.len(), headers, url, effective_url: url, redirect_count: 0, body: data, truncated: false}
  let missing = {status: 200, reason: "OK", bytes: 4, headers, url, effective_url: url, redirect_count: 0, body: b"null", truncated: false}
  test.mock(ctx, "net.request_many", {pool: "hn"}, Ok([Ok(first)]))
  test.mock(ctx, "net.request_many", {pool: "hn"}, Ok([Ok(missing)]))
  assert command.start(["7", "--out", (dir / "result.html").display()])? == 1
  assert (fs.children(dir)? |> collect()).is_empty()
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
    assert "Interrupted." in child.stderr.decode_lossy()
    assert !(dir / "stage").exists()?
    assert !(dir / "published").exists()?
  }
}
