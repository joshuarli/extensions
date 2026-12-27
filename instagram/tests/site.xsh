use fsutil
use layout
use model
use render

type Ran = {code: Int, out: Str, err: Str}

proc home(ctx: TestContext) -> Result[Path, Error] {
  path.absolute(ctx.file)?.parent().parent()
}

proc repo(ctx: TestContext) -> Result[Path, Error] { home(ctx)?.parent() }

proc xsh_binary(ctx: TestContext) -> Result[Path, Error] {
  let named = e"INSTAGRAM_XSH" ?? ""
  if named != "" { return fp"{named}" }
  match process.which("xsh") {
    Ok(found) => { return found }
    Err(_) => ()
  }
  let host_result = process.capture(process.command_argv("uname", ["uname", "-sm"]))?
  let host = host_result.stdout.decode_lossy().trim()
  let target = match host {
    "Darwin arm64" => "aarch64-apple-darwin"
    "Linux x86_64" => "x86_64-unknown-linux-musl"
    "Linux aarch64" => "aarch64-unknown-linux-musl"
    "Linux arm64" => "aarch64-unknown-linux-musl"
    else => { fail f"no XSH runtime target for {host}" }
  }
  let lock = fsutil.read_text_or_null(home(ctx)? / "xsh-runtime.lock")? ?? ""
  for line in lock.split("\n") {
    if line.starts_with(target + " ") {
      let fields = line.split(" ")
      if fields.len() >= 4 {
        let candidate = fp"{e"HOME" ?? ""}/.cache/usr-xsh/{fields[3]}"
        if candidate.exists()? { return candidate }
      }
    }
  }
  fail "Put xsh on PATH or set INSTAGRAM_XSH to an xsh binary."
}

proc run_xsh(ctx: TestContext, words: List[Str]) -> Result[Ran, Error] {
  let base = home(ctx)?
  let xsh = xsh_binary(ctx)?
  let env = {XSH_MODULE_PATH: base.display()}
  let argv = [xsh.display(), (base / "main.xsh").display(), "--", @words]
  let got = process.capture(process.command_argv(xsh, argv, env: env, timeout: 30s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

proc run_ts(ctx: TestContext, words: List[Str]) -> Result[Ran, Error] {
  let root = repo(ctx)?
  let cli = root / "instagram-archive-cli/src/cli.ts"
  let got = process.capture(process.command_argv("node", ["node", cli.display(), @words], cwd: root, timeout: 30s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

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

test build_site_matches_typescript_byte_for_byte { |ctx|
  let dir = test.temp_dir(ctx)?
  let source = dir / "source"
  let _ = seed_collection(source, "profile", "alice", sample_posts())?
  fsutil.write_atomic_text(source / "@alice/media/img1.jpg", "photo")?
  fsutil.write_atomic_text(source / "@alice/media/car1_1.jpg", "photo1")?
  fsutil.write_atomic_text(source / "@alice/media/car1_2.mp4", "video1")?
  let imported = run_ts(ctx, ["info", "--out", source.display()])?
  assert imported.code == 0, imported.err
  let ts_root = dir / "ts"
  let xsh_root = dir / "xsh"
  let _ = fs.copy_tree(source, ts_root)?
  let _ = fs.copy_tree(source, xsh_root)?
  let ts_built = run_ts(ctx, ["build", "--out", ts_root.display()])?
  assert ts_built.code == 0, ts_built.err
  let xsh_built = run_xsh(ctx, ["build", "--out", xsh_root.display()])?
  assert xsh_built.code == 0, xsh_built.err
  assert xsh_built.out == f"Built 1 collections and 2 posts at {xsh_root.display()}/index.html\n"
  assert "Built 1 collections and 2 posts at " in ts_built.out
  compare_trees(xsh_root, ts_root)?
  assert "href=\"@alice/alice.html\"" in (xsh_root / "index.html").read_text()?
  let page = (xsh_root / "@alice/alice.html").read_text()?
  assert "<img src=\"media/img1.jpg\" alt=\"img1\" loading=\"lazy\">" in page
  assert "<video src=\"media/car1_2.mp4\" controls preload=\"metadata\" aria-label=\"car1\"></video>" in page
}

test build_migrates_legacy_images_once_and_reports_conflicts { |ctx|
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let folder = seed_collection(out, "profile", "alice", [])?
  fsutil.write_atomic_text(folder / "images/img1.jpg", "photo")?
  for _ in range(2) {
    let built = run_xsh(ctx, ["build", "--out", out.display()])?
    assert built.code == 0, built.err
  }
  assert !(folder / "images").exists()?
  assert (folder / "media/img1.jpg").read_text()? == "photo"
  let built = run_xsh(ctx, ["build", "--out", out.display()])?
  assert built.code == 0, built.err
  let conflict = test.temp_dir(ctx)?
  let cdir = seed_collection(conflict, "profile", "alice", [])?
  fsutil.write_atomic_text(cdir / "images/img1.jpg", "photo")?
  fsutil.write_atomic_text(cdir / "media/img1.jpg", "different")?
  let refused = run_xsh(ctx, ["build", "--out", conflict.display()])?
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
  let built = run_xsh(ctx, ["build", "--out", out.display(), "--media-dir", "assets/my media"])?
  assert built.code == 0, built.err
  assert "assets/my%20media/img1.jpg" in (folder / "alice.html").read_text()?
  assert (out / "index.html.part").read_text()? == "foreign staging"
  let meta = fs.stat(out / "index.html")?
  assert meta.mode == 0o100600, f"{meta.mode}"
  let again = run_xsh(ctx, ["build", "--out", out.display(), "--media-dir", "assets/my media"])?
  assert again.code == 0, again.err
  assert "built 1 collections, 2 posts (0 written, 6 unchanged)" in again.err, again.err
  assert (out / "README.md").read_text()? == render.archive_readme("assets/my media")
}

test legacy_import_reports_bad_state_and_record_lines { |ctx|
  let dir = test.temp_dir(ctx)?
  let bad_state = dir / "bad-state"
  let folder = seed_collection(bad_state, "profile", "alice", [])?
  (folder / "state.json").write_atomic("{\"format\":\"wrong\"}")?
  let refused = run_xsh(ctx, ["info", "--out", bad_state.display()])?
  assert refused.code == 1 and "Invalid or missing collection state" in refused.err, refused.err
  let bad_record = dir / "bad-record"
  let folder2 = seed_collection(bad_record, "profile", "alice", [])?
  (folder2 / "records.jsonl").write_atomic("{\"shortcode\":\"ok\",\"username\":\"alice\",\"postType\":\"image\",\"caption\":null,\"media\":[]}\n{\"shortcode\":\"bad\",\"username\":\"alice\",\"postType\":\"image\",\"media\":[]}\n")?
  let refused_record = run_xsh(ctx, ["info", "--out", bad_record.display()])?
  assert refused_record.code == 1 and "line 2" in refused_record.err, refused_record.err
  let ignored = dir / "ignored"
  ignored.mkdir()?
  let _ = seed_collection(ignored, "profile", "alice", sample_posts())?
  (ignored / "@incomplete").mkdir()?
  (ignored / "index.html").write_atomic("")?
  let info = run_xsh(ctx, ["info", "--out", ignored.display()])?
  assert info.code == 0 and ("1 collection(s), 2 post(s)" in info.out), info.out + info.err
}

test info_labels_profile_saved_and_tagged_collections { |ctx|
  let dir = test.temp_dir(ctx)?
  let _ = seed_collection(dir, "profile", "alice", sample_posts())?
  let _ = seed_collection(dir, "saved", "alice-saved", [])?
  let _ = seed_collection(dir, "tagged", "alice-tagged", [])?
  let info = run_xsh(ctx, ["info", "--out", dir.display()])?
  assert info.code == 0, info.err
  assert info.out == "3 collection(s), 2 post(s)\n  @alice: 2\n  Saved from @alice: 0\n  Tagged from @alice: 0\n", info.out
  let trusted = test.temp_dir(ctx)?
  let folder = seed_collection(trusted, "profile", "alice-tagged", [{
    shortcode: "abc123", username: "alice-tagged", postType: "image", caption: null, media: [],
  }])?
  let info2 = run_xsh(ctx, ["info", "--out", trusted.display()])?
  assert info2.out == "1 collection(s), 1 post(s)\n  @alice-tagged: 1\n", info2.out
  let built = run_xsh(ctx, ["build", "--out", trusted.display()])?
  assert built.code == 0, built.err
  let data = json.decode((folder / "data/alice-tagged.json").read_text()?)?
  assert model.as_text(json.get(data, [0, "kind"], null)) == "profile"
}

test build_and_info_work_without_a_browser { |ctx|
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let built = run_xsh(ctx, ["build", "--out", out.display()])?
  assert built.code == 0, built.err
  assert built.out == f"Built 0 collections and 0 posts at {out.display()}/index.html\n"
  assert "<title>Instagram archive</title>" in (out / "index.html").read_text()?
  assert "Generated by `pnpm dl ig`" in (out / "README.md").read_text()?
  let info = run_xsh(ctx, ["info", "--out", out.display()])?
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
  let ran = run_xsh(ctx, ["build", "--out", out.display()])?
  assert ran.code == 1, ran.err
  assert (folder / "alice.html/blocked").read_text()? == "x"
  assert (out / ".posts.json.left.tmp").read_text()? == "cut"
  let staged = fsutil.list_names(out)? |> where { .ends_with(".tmp") } |> collect()
  assert staged == [".posts.json.left.tmp"]
}
