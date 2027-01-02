use route

pure words(input: Str, rest: List[Str]) -> Str {
  let found = route.choose(input, rest)
  if found == null { "none" } else { [found.name, @found.words].join(" ") }
}

test addresses_choose_their_command {
  const ID = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  assert words(ID, []) == "youtube download " + ID
  assert words("https://youtu.be/dQw4w9WgXcQ", ["--audio"]) == "youtube download https://youtu.be/dQw4w9WgXcQ --audio"
  assert words(ID, ["--transcript", "--format=srt"]) == f"youtube {ID} --format=srt"
  assert words("https://x.com/jack", ["--offline"]) == "x download jack --offline"
  assert words("https://x.com/jack/status/20", []) == "x post https://x.com/jack/status/20"
  assert words("https://mobile.twitter.com/jack/status/20?s=20", []) == "x post https://mobile.twitter.com/jack/status/20?s=20"
  assert words("https://mobile.twitter.com/jack?s=20", []) == "x download jack"
  assert words("https://www.instagram.com/alice/reel/ABC123_-xyz/?igsh=1", []) == "ig https://www.instagram.com/reel/ABC123_-xyz/"
  assert words("https://instagram.com/alice.b/", []) == "ig update @alice.b"
  assert words("https://letterboxd.com/film/alien/", []) == "letterboxd https://letterboxd.com/film/alien/"
  assert words("https://news.ycombinator.com/item?id=1", []) == "hn https://news.ycombinator.com/item?id=1"
  assert words("https://chatgpt.com/g/g-abc/c/123", []) == "chatgpt https://chatgpt.com/g/g-abc/c/123"
}

test other_pages_are_saved_with_onefile {
  for page in ["https://example.com/a", "https://x.com/home", "https://www.instagram.com/explore/", "https://news.ycombinator.com/", "https://youtube.com.example.org/watch?v=dQw4w9WgXcQ"] {
    assert words(page, ["--portable"]) == f"onefile {page} --portable"
  }
}

test commands_and_other_schemes_are_not_addresses {
  for text in ["x", "youtube", "bad command", "--help", "file:///etc/passwd", "javascript:alert(1)"] { assert route.choose(text, []) == null }
}
