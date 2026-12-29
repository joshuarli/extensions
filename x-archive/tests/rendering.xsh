test renders_posts_beyond_the_document_event_limit { |ctx|
  let dir = test.temp_dir(ctx)?
  let output = dir / "archive.html"
  let padding = "0,".repeat(100000)? + "0"
  let entries = ["{" + f"\"tweet_id\":\"{index}\",\"raw\":[{padding}]" + "}" for index in range(41)]
  (dir / "likes.json").write("{\"likes\":[" + entries.join(",") + "]}")
  let binary = e"DL_XSH"?
  let child = process.capture(process.command_argv(binary, [binary, "render.xsh", "--", dir.display(), output.display(), "media"]))?
  assert child.status.ok, child.stderr.decode_lossy()
  let page = output.read_text()?
  assert "id=\"post-40\"" in page
  assert "41 posts" in page
}
