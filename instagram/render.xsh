##! Static site files rendered from archived collections.

use fsutil
use model

const DEFAULT_MEDIA_DIRECTORY = "media"

## One rendered file path and its exact contents.
export type SiteFile = {name: Str, content: Str}
## The files of one collection page and its post count.
export type Rendered = {files: List[SiteFile], count: Int}

## The shared stylesheet written beside every page.
export const SITE_CSS = "body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem}article{border-top:1px solid #ccc;padding:1rem 0}img,video{max-width:100%;height:auto}small{color:#666}"

pure media_element(post: model.Post, path: Str, media_url: Str) -> Str {
  let name = fsutil.escape_html(model.as_text(json.get(post, ["shortcode"], null)) ?? "")
  let source = fsutil.escape_html(media_url + "/" + fsutil.encode_uri_component(path))
  let post_type = model.as_text(json.get(post, ["postType"], null)) ?? ""
  if post_type == "video" or path.ends_with(".mp4") {
    let lazy = "pre" + "load=\"metadata\""
    return f"<video src=\"{source}\" controls {lazy} aria-label=\"{name}\"></video>"
  }
  f"<img src=\"{source}\" alt=\"{name}\" loading=\"lazy\">"
}

pure post_html(post: model.Post, kind: Str, media_url: Str) -> Str {
  let shortcode = model.as_text(json.get(post, ["shortcode"], null)) ?? ""
  let escaped = fsutil.escape_html(shortcode)
  let caption_text = model.as_text(json.get(post, ["caption"], null))
  let caption = if caption_text == null { "" } else { f"<p>{fsutil.escape_html(caption_text)}</p>" }
  let username = model.as_text(json.get(post, ["username"], null))
  let author = if kind == "tagged" {
    f"<small>Tagged post by {if username == null { "unknown" } else { "@" + fsutil.escape_html(username) }}</small>"
  } else if username == null { "" } else { f"<small>@{fsutil.escape_html(username)}</small>" }
  let media = [("    " + media_element(post, path, media_url)) for path in model.media_paths(post)].join("\n")
  f"<article id=\"{escaped}\">\n  <h3>{escaped}</h3>\n  {author}\n{media}\n  {caption}\n</article>"
}

pure json_media(media: List[Str]) -> List[Str] {
  if media.is_empty() { return ["    \"media\": []"] }
  var lines = ["    \"media\": ["]
  for index in range(media.len()) {
    let comma = if index + 1 < media.len() { "," } else { "" }
    lines += [f"      {fsutil.json_string(media[index])}{comma}"]
  }
  lines += ["    ]"]
  lines
}

pure data_json(posts: List[model.Post], kind: Str) -> Str {
  if posts.is_empty() { return "[]\n" }
  var lines = ["["]
  for index in range(posts.len()) {
    let post = posts[index]
    let shortcode = model.as_text(json.get(post, ["shortcode"], null)) ?? ""
    let username = model.as_text(json.get(post, ["username"], null))
    let post_type = model.as_text(json.get(post, ["postType"], null)) ?? ""
    let caption = model.as_text(json.get(post, ["caption"], null))
    lines += ["  {"]
    lines += [f"    \"kind\": {fsutil.json_string(kind)},"]
    lines += [f"    \"shortcode\": {fsutil.json_string(shortcode)},"]
    lines += [f"    \"username\": {if username == null { "null" } else { fsutil.json_string(username) }},"]
    lines += [f"    \"postType\": {fsutil.json_string(post_type)},"]
    lines += [f"    \"caption\": {if caption == null { "null" } else { fsutil.json_string(caption) }},"]
    let media_lines = json_media(model.media_paths(post))
    for line in media_lines { lines += [line] }
    let object_comma = if index + 1 < posts.len() { "," } else { "" }
    lines += [f"  }}{object_comma}"]
  }
  lines += ["]"]
  lines.join("\n") + "\n"
}

## Render one collection page and its data JSON.
export pure render_collection(state: Map[Any], posts: List[model.Post], media_dir: Str = DEFAULT_MEDIA_DIRECTORY) -> Rendered {
  let key = model.as_text(json.get(state, ["key"], null)) ?? ""
  let kind = model.as_text(json.get(state, ["kind"], null)) ?? ""
  let escaped_key = fsutil.escape_html(key)
  let sorted = posts |> sort-by(desc: true) { model.as_text(json.get(., ["shortcode"], null)) ?? "" } |> collect()
  let media_url = [fsutil.encode_uri_component(part) for part in media_dir.split("/")].join("/")
  let cards = [post_html(post, kind, media_url) for post in sorted].join("\n")
  let body = "<!doctype html>\n<html lang=\"en\">\n<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>"
    + escaped_key + "</title><link rel=\"stylesheet\" href=\"site.css\"></head>\n<body>\n<h1>" + escaped_key + "</h1>\n<p><a href=\"../index.html\">All collections</a></p>\n"
    + cards + "\n</body>\n</html>\n"
  let html_file: SiteFile = {name: key + ".html", content: body}
  let data_file: SiteFile = {name: "data/" + key + ".json", content: data_json(sorted, kind)}
  Rendered(files: [html_file, data_file], count: sorted.len())
}

## Render the root index linking every collection.
export pure render_index(collections: List[Map[Any]]) -> Str {
  let links = [encoded_link(model.as_text(json.get(state, ["key"], null)) ?? "") for state in collections].join("\n")
  "<!doctype html>\n<html lang=\"en\">\n<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Instagram archive</title><link rel=\"stylesheet\" href=\"site.css\"></head>\n<body>\n<h1>Instagram archive</h1>\n<ul>\n"
    + links + "\n</ul>\n</body>\n</html>\n"
}

pure encoded_link(key: Str) -> Str {
  let encoded = fsutil.escape_html(fsutil.encode_uri_component(key))
  f"<li><a href=\"@{encoded}/{encoded}.html\">{fsutil.escape_html(key)}</a></li>"
}

## The archive root README written by build.
export pure archive_readme(media_dir: Str) -> Str {
  "# Instagram archive\n\nGenerated by `pnpm dl ig`. Each `@name` folder is one collection:\n`@username` holds that profile's posts; `@username-saved` holds its Saved tab.\n\n`archive.db` stores posts and collection checkpoints.\nEach collection contains `"
    + media_dir + "/` (photos and videos) and the\nrendered `username.html` and `data/` files after `pnpm dl ig build`.\n\n`index.html` at this root links every collection. Refresh with\n`pnpm dl ig update @username ...`, then run `pnpm dl ig build` again.\nSign in to Instagram once in Helium on 127.0.0.1:9222; no cookies are stored here.\n"
}
