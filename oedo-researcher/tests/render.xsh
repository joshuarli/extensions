use fsutil
use render
use store
use support

proc decode_list(text: Str) -> Result[List[Any], Error] {
  let decoded = json.decode(text)?
  decoded.require(List[Any])?
}

proc posts_from_recorded(ctx: TestContext, dir: Path) -> Result[List[store.Post], Error] {
  let items = decode_list(support.recorded(ctx, "render-posts.json")?)?
  var lines: List[Str] = []
  for item in items { lines += [json.encode(item)?] }
  let store_ = store.research_store(dir.display(), "photos")?
  fsutil.write_atomic_text(store_.posts_path, lines.join("\n") + "\n")?
  store.load_posts(store_)
}

proc vendors_from_recorded(ctx: TestContext, dir: Path) -> Result[List[store.Vendor], Error] {
  let items = decode_list(support.recorded(ctx, "render-vendors.json")?)?
  var lines: List[Str] = []
  for item in items { lines += [json.encode(item)?] }
  let store_ = store.research_store(dir.display(), "photos")?
  fsutil.write_atomic_text(store_.vendors_path, lines.join("\n") + "\n")?
  store.load_vendors(store_)
}

test rendered_pages_match_typescript_byte_for_byte { |ctx|
  let dir = test.temp_dir(ctx)?
  let store_ = store.research_store(dir.display(), "photos")?
  store.init_store(store_)?
  let posts = posts_from_recorded(ctx, dir)?
  let vendors_list = vendors_from_recorded(ctx, dir)?
  fsutil.write_atomic_text(store_.media_dir / "A1.jpg", "image-bytes")?
  fsutil.write_atomic_text(store_.media_dir / "A1_2.jpg", "image-bytes")?
  let pages = render.render_site(store_, posts, vendors_list)?
  assert pages.index_path == store.join_text(dir.display(), "index.html")
  assert pages.vendors_path == store.join_text(dir.display(), "vendors.html")
  assert (dir / "index.html").read_text()? == support.recorded(ctx, "render-sample/index.html")?
  assert (dir / "vendors.html").read_text()? == support.recorded(ctx, "render-sample/vendors.html")?
  assert (dir / "vendors.md").read_text()? == support.recorded(ctx, "render-sample/vendors.md")?
  let vendors_html = (dir / "vendors.html").read_text()?
  assert "javascript:" not in vendors_html
  assert "https://example.com/shop" in vendors_html
}

test empty_render_matches_typescript { |ctx|
  let dir = test.temp_dir(ctx)?
  let store_ = store.research_store(dir.display(), "photos")?
  store.init_store(store_)?
  let empty_posts: List[store.Post] = []
  let empty_vendors: List[store.Vendor] = []
  let _ = render.render_site(store_, empty_posts, empty_vendors)?
  assert (dir / "index.html").read_text()? == support.recorded(ctx, "render-empty/index.html")?
  assert (dir / "vendors.html").read_text()? == support.recorded(ctx, "render-empty/vendors.html")?
  assert (dir / "vendors.md").read_text()? == support.recorded(ctx, "render-empty/vendors.md")?
}
