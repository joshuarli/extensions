##! Render the archive site and its README.

use archive_db
use control
use fsutil
use layout
use model
use render

## Totals of one site build.
export type BuildSummary = {collections: Int, posts: Int, index_path: Str}

proc write_if_changed(path: Path, content: Str) -> Result[Int, Error] {
  let existing = fsutil.read_text_or_null(path)?
  if existing == content { return 0 }
  fsutil.write_atomic_text(path, content)?
  1
}

## Render every collection page, the index, stylesheets and README.
export proc build_site(db: SqliteDb, root: Path, media_dir: Str, run_: control.Run) -> Result[BuildSummary, Error] {
  var states: List[Map[Any]] = []
  var posts = 0
  var written = 0
  var skipped = 0
  for key in archive_db.list_collections(db)? {
    control.check(run_)?
    let dir = layout.collection_dir(root, key)
    let state = archive_db.collection(db, key)?
    if state == null { fail f"Missing collection: {key}" }
    let collection_posts = archive_db.posts(db, key)?
    let _ = layout.prepare_media_dir(dir, media_dir)?
    let page = render.render_collection(state?, collection_posts, media_dir)
    for file in page.files {
      let path = layout.join_rel(dir, file.name)
      let result = write_if_changed(path, file.content)?
      if result == 0 { skipped += 1 } else { written += 1 }
    }
    let css_path = dir / "site.css"
    let css_result = write_if_changed(css_path, render.SITE_CSS)?
    if css_result == 0 { skipped += 1 } else { written += 1 }
    states += [state?]
    posts += page.count
    control.progress(run_, "build", states.len(), states.len(), key)?
  }
  let index_path = root / "index.html"
  let index_result = write_if_changed(index_path, render.render_index(states))?
  if index_result == 0 { skipped += 1 } else { written += 1 }
  let root_css_result = write_if_changed(root / "site.css", render.SITE_CSS)?
  if root_css_result == 0 { skipped += 1 } else { written += 1 }
  let readme_result = write_if_changed(root / "README.md", render.archive_readme(media_dir))?
  if readme_result == 0 { skipped += 1 } else { written += 1 }
  control.finish(run_, f"built {states.len()} collections, {posts} posts ({written} written, {skipped} unchanged)")?
  BuildSummary(collections: states.len(), posts: posts, index_path: index_path.display())
}
