use fsutil
use layout
use model
use render
use support

proc home(ctx: TestContext) -> Result[Path, Error] { support.home(ctx) }

proc seed_collection(root: Path, kind: Str, key: Str, posts: List[model.Post]) -> Result[Path, Error] {
  let dir = root / ("@" + key)
  dir.mkdir()?
  let state = model.empty_collection(kind, key)
  (dir / "state.json").write_atomic(model.encode_collection(state))?
  var lines: List[Str] = []
  for post in posts { lines += [json.encode(post)?] }
  (dir / "records.jsonl").write_atomic(lines.join("\n") + (if lines.is_empty() { "" } else { "\n" }))?
  dir
}

proc sample_posts() -> List[model.Post] {
  let image: model.Post = {shortcode: "img1", username: "alice", postType: "image", caption: "hello <world> & \"quotes\"", media: [{url: "https://cdn/big.jpg", kind: "image", width: 800, height: 600}]}
  let carousel: model.Post = {shortcode: "car1", username: "alice", postType: "carousel", caption: null, media: [{url: "https://cdn/1.jpg", kind: "image", width: 10, height: 10}, {url: "https://cdn/2.mp4", kind: "video", width: 20, height: 20}]}
  [image, carousel]
}

proc relative_files(root: Path) -> Result[List[Str], Error] {
  var out: List[Str] = []
  for entry in fs.walk(root, gitignore: false, hidden: true)? {
    if entry.kind != "file" { continue }
    let rel = entry.path.relative_to(root).display()
    if rel in ["archive.db", ".archive-lock"] { continue }
    out += [rel]
  }
  out |> sort() |> collect()
}

proc compare_trees(a: Path, b: Path) -> Result[Unit, Error] {
  let left = relative_files(a)?
  let right = relative_files(b)?
  assert left == right, json.encode([left, right])?
  for rel in left {
    let first = (a / rel).read_bytes()?
    let second = (b / rel).read_bytes()?
    assert first == second, f"files differ: {rel}"
  }
  Ok(())
}

test render_collection_escapes_and_encodes_media_paths {
  let post: model.Post = {
    shortcode: "abc123", username: "<script>", postType: "image", caption: "hi & 'q'",
    media: [{url: "https://cdn/x.jpg", kind: "image", width: 1, height: 1}],
  }
  let state = model.empty_collection("saved", "alice-saved")
  let page = render.render_collection(state, [post], "assets/my media")
  let html = page.files[0].content
  assert page.files[0].name == "alice-saved.html"
  assert "&lt;script&gt;" in html
  assert "hi &amp; &#39;q&#39;" in html
  assert "assets/my%20media/abc123.jpg" in html
  assert "<h1>alice-saved</h1>" in html
  let data = json.decode(page.files[1].content)?
  assert model.as_text(json.get(data, [0, "kind"], null)) == "saved"
  assert model.as_text(json.get(data, [0, "media", 0], null)) == "abc123.jpg"
  let tagged_post: model.Post = {
    shortcode: "abc123", username: "bob", postType: "image", caption: null,
    media: [{url: "https://cdn/x.jpg", kind: "image", width: 1, height: 1}],
  }
  let tagged_page = render.render_collection(model.empty_collection("tagged", "alice-tagged"), [tagged_post])
  assert "Tagged post by @bob" in tagged_page.files[0].content
  assert model.as_text(json.get(json.decode(tagged_page.files[1].content)?, [0, "kind"], null)) == "tagged"
  assert "Tagged post" not in render.render_collection(model.empty_collection("profile", "alice"), [tagged_post]).files[0].content
  let index = render.render_index([model.empty_collection("profile", "alice")])
  assert "<a href=\"@alice/alice.html\">alice</a>" in index
  assert "img,video{max-width:100%;height:auto}" in render.SITE_CSS
}

# The recorded archives were written and rendered by the TypeScript version.
test typescript_archives_open_unchanged_and_render_byte_for_byte { |ctx|
  let dir = test.temp_dir(ctx)?
  for {name, version} in [{name: "unowned", version: 1}, {name: "owned", version: 2}] {
    let recorded = home(ctx)? / "tests/fixtures/recorded" / name
    let root = dir / name
    let _ = fs.copy_tree(recorded, root)?
    for made in ["index.html", "site.css", "README.md", "@alice/alice.html", "@alice/site.css", "@alice/data/alice.json"] { (root / made).remove()? }
    let info = support.run_main(ctx, ["info", "--out", root.display()])?
    assert info.code == 0 and info.out == "1 collection(s), 2 post(s)\n  @alice: 2\n", info.out + info.err
    let built = support.run_main(ctx, ["build", "--out", root.display()])?
    assert built.code == 0, built.err
    assert built.out == f"Built 1 collections and 2 posts at {root.display()}/index.html\n", built.out
    compare_trees(root, recorded)?
    assert (root / "archive.db").read_bytes()? == (recorded / "archive.db").read_bytes()?, name
    let db = sqlite.open(root / "archive.db", mode: .ReadOnly, busy_timeout: 0ms)?
    assert db.query("PRAGMA user_version")?.rows[0][0].require(Int)? == version, name
    if version == 2 { assert db.query("SELECT account_id FROM archive_identity")?.rows[0][0].require(Str)? == "owner-A" }
    let _ = db.close()
  }
}

test build_migrates_legacy_images_once_and_reports_conflicts { |ctx|
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let folder = seed_collection(out, "profile", "alice", [])?
  fsutil.write_atomic_text(folder / "images/img1.jpg", "photo")?
  for _ in range(2) {
    let built = support.run_main(ctx, ["build", "--out", out.display()])?
    assert built.code == 0, built.err
  }
  assert !(folder / "images").exists()?
  assert (folder / "media/img1.jpg").read_text()? == "photo"
  let built = support.run_main(ctx, ["build", "--out", out.display()])?
  assert built.code == 0, built.err
  let conflict = test.temp_dir(ctx)?
  let cdir = seed_collection(conflict, "profile", "alice", [])?
  fsutil.write_atomic_text(cdir / "images/img1.jpg", "photo")?
  fsutil.write_atomic_text(cdir / "media/img1.jpg", "different")?
  let refused = support.run_main(ctx, ["build", "--out", conflict.display()])?
  assert refused.code == 1 and "Both media folders exist" in refused.err, refused.err
  assert (cdir / "images/img1.jpg").read_text()? == "photo"
  assert (cdir / "media/img1.jpg").read_text()? == "different"
}

test build_custom_media_dir_and_preserves_foreign_staging { |ctx|
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let folder = seed_collection(out, "profile", "alice", sample_posts())?
  fsutil.write_atomic_text(folder / "assets/my media/img1.jpg", "photo")?
  fsutil.write_atomic_text(out / "index.html.part", "foreign staging")?
  let built = support.run_main(ctx, ["build", "--out", out.display(), "--media-dir", "assets/my media"])?
  assert built.code == 0, built.err
  assert "assets/my%20media/img1.jpg" in (folder / "alice.html").read_text()?
  assert (out / "index.html.part").read_text()? == "foreign staging"
  let meta = fs.stat(out / "index.html")?
  assert meta.mode == 0o100600, f"{meta.mode}"
  let again = support.run_main(ctx, ["build", "--out", out.display(), "--media-dir", "assets/my media"])?
  assert again.code == 0, again.err
  assert "built 1 collections, 2 posts (0 written, 6 unchanged)" in again.err, again.err
  assert (out / "README.md").read_text()? == render.archive_readme("assets/my media")
}

test legacy_import_reports_bad_state_and_record_lines { |ctx|
  let dir = test.temp_dir(ctx)?
  let bad_state = dir / "bad-state"
  let folder = seed_collection(bad_state, "profile", "alice", [])?
  (folder / "state.json").write_atomic("{\"format\":\"wrong\"}")?
  let refused = support.run_main(ctx, ["info", "--out", bad_state.display()])?
  assert refused.code == 1 and "Invalid or missing collection state" in refused.err, refused.err
  let bad_record = dir / "bad-record"
  let folder2 = seed_collection(bad_record, "profile", "alice", [])?
  (folder2 / "records.jsonl").write_atomic("{\"shortcode\":\"ok\",\"username\":\"alice\",\"postType\":\"image\",\"caption\":null,\"media\":[]}\n{\"shortcode\":\"bad\",\"username\":\"alice\",\"postType\":\"image\",\"media\":[]}\n")?
  let refused_record = support.run_main(ctx, ["info", "--out", bad_record.display()])?
  assert refused_record.code == 1 and "line 2" in refused_record.err, refused_record.err
  let ignored = dir / "ignored"
  ignored.mkdir()?
  let _ = seed_collection(ignored, "profile", "alice", sample_posts())?
  (ignored / "@incomplete").mkdir()?
  (ignored / "index.html").write_atomic("")?
  let info = support.run_main(ctx, ["info", "--out", ignored.display()])?
  assert info.code == 0 and ("1 collection(s), 2 post(s)" in info.out), info.out + info.err
}

test info_labels_profile_saved_and_tagged_collections { |ctx|
  let dir = test.temp_dir(ctx)?
  let _ = seed_collection(dir, "profile", "alice", sample_posts())?
  let _ = seed_collection(dir, "saved", "alice-saved", [])?
  let _ = seed_collection(dir, "tagged", "alice-tagged", [])?
  let info = support.run_main(ctx, ["info", "--out", dir.display()])?
  assert info.code == 0, info.err
  assert info.out == "3 collection(s), 2 post(s)\n  @alice: 2\n  Saved from @alice: 0\n  Tagged from @alice: 0\n", info.out
  let trusted = test.temp_dir(ctx)?
  let folder = seed_collection(trusted, "profile", "alice-tagged", [{
    shortcode: "abc123", username: "alice-tagged", postType: "image", caption: null, media: [],
  }])?
  let info2 = support.run_main(ctx, ["info", "--out", trusted.display()])?
  assert info2.out == "1 collection(s), 1 post(s)\n  @alice-tagged: 1\n", info2.out
  let built = support.run_main(ctx, ["build", "--out", trusted.display()])?
  assert built.code == 0, built.err
  let data = json.decode((folder / "data/alice-tagged.json").read_text()?)?
  assert model.as_text(json.get(data, [0, "kind"], null)) == "profile"
}

test build_and_info_work_without_a_browser { |ctx|
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let built = support.run_main(ctx, ["build", "--out", out.display()])?
  assert built.code == 0, built.err
  assert built.out == f"Built 0 collections and 0 posts at {out.display()}/index.html\n"
  assert "<title>Instagram archive</title>" in (out / "index.html").read_text()?
  assert "Generated by `pnpm dl ig`" in (out / "README.md").read_text()?
  let info = support.run_main(ctx, ["info", "--out", out.display()])?
  assert info.code == 0 and info.out == "0 collection(s), 0 post(s)\n"
  assert !(out / "index.html.part").exists()?
}

test a_failed_page_leaves_other_files_whole { |ctx|
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let folder = seed_collection(out, "profile", "alice", sample_posts())?
  folder.mkdir()?
  (folder / "alice.html").mkdir()?
  fsutil.write_atomic_text(folder / "alice.html/blocked", "x")?
  fsutil.write_atomic_text(out / ".posts.json.left.tmp", "cut")?
  let ran = support.run_main(ctx, ["build", "--out", out.display()])?
  assert ran.code == 1, ran.err
  assert (folder / "alice.html/blocked").read_text()? == "x"
  assert (out / ".posts.json.left.tmp").read_text()? == "cut"
  let staged = fsutil.list_names(out)? |> where { .ends_with(".tmp") } |> collect()
  assert staged == [".posts.json.left.tmp"]
}
