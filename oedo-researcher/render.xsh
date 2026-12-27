##! Oedo gallery, vendor table and Markdown rendering.

use fsutil
use store

const STYLE = "\n"
  + ":root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif; }\n"
  + "body { margin: 0; padding: 24px; background: #111318; color: #ececf1; }\n"
  + "header { position: sticky; top: 0; z-index: 2; background: #111318ee; padding: 0 0 16px; border-bottom: 1px solid #2c3038; }\n"
  + "h1 { font-size: 22px; margin: 0 0 8px; }\n"
  + "p.meta { color: #9aa0ac; margin: 0 0 12px; }\n"
  + "input { width: min(520px, 100%); padding: 10px 12px; border-radius: 8px; border: 1px solid #333844; background: #1b1e25; color: inherit; }\n"
  + ".grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; margin-top: 16px; }\n"
  + "figure { margin: 0; position: relative; background: #1b1e25; border-radius: 8px; overflow: hidden; aspect-ratio: 3 / 4; }\n"
  + "figure img { width: 100%; height: 100%; object-fit: cover; display: block; }\n"
  + "figcaption { position: absolute; inset: auto 0 0 0; padding: 8px; font-size: 12px; background: linear-gradient(transparent, #000c); opacity: 0; transition: opacity .15s; }\n"
  + "figure:hover figcaption { opacity: 1; }\n"
  + "a { color: #9fc4ff; text-decoration: none; }\n"
  + "table { border-collapse: collapse; width: 100%; margin-top: 16px; font-size: 14px; }\n"
  + "th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #2c3038; vertical-align: top; }\n"
  + "th { color: #9aa0ac; }\n"
  + ".bio { color: #b9bec8; max-width: 520px; }\n"

## Paths written by the site renderer.
export type RenderedSite = {index_path: Str, vendors_path: Str}

pure valid_url_char(character: Str) -> Bool {
  let code = character.ord() ?? 0
  code > 32 and code != 127
}

## Normalize an http(s) URL as the JavaScript URL constructor does for simple URLs.
export pure safe_http_url(value: Str?) -> Str? {
  if value == null { return null }
  let raw = value ?? ""
  if raw == "" { return null }
  let marker = raw.find("://")
  if marker == null { return null }
  let scheme = raw[..marker ?? 0].lower()
  if scheme != "http" and scheme != "https" { return null }
  let rest = raw[(marker ?? 0) + 3..]
  if rest == "" { return null }
  var authority_end = rest.count_chars()
  for index in range(rest.count_chars()) {
    let character = rest[index..index + 1]
    if character == "/" or character == "?" or character == "#" {
      authority_end = index
      break
    }
  }
  let authority = rest[..authority_end]
  if authority == "" { return null }
  let tail = rest[authority_end..]
  for character in raw {
    if !valid_url_char(character) { return null }
  }
  let host = authority.lower()
  let path_tail = if tail == "" { "/" } else if tail.starts_with("?") or tail.starts_with("#") { "/" + tail } else { tail }
  scheme + "://" + host + path_tail
}

proc collapsed(text: Str) -> Str { rx"\s+".replace(text, with: " ") }

proc group_digits(digits: Str) -> Str {
  var out = ""
  let length = digits.count_chars()
  for index in range(length) {
    if index > 0 and (length - index) % 3 == 0 { out += "," }
    out += digits[index..index + 1]
  }
  out
}

proc locale_number(value: Float) -> Str {
  let text = f"{value}"
  let parts = text.split(".", maxsplit: 1)
  let whole = group_digits(parts[0])
  if parts.len() > 1 { whole + "." + parts[1] } else { whole }
}

proc exists_file(path: Path) -> Bool {
  match fs.stat(path) {
    Ok(_) => true
    Err(_) => false
  }
}

type CardEntry = {post: store.Post, files: List[Str]}

proc image_files(store_: store.ResearchStore, post: store.Post) -> List[Str] {
  var files: List[Str] = []
  for index in range(post.images.len()) {
    let name = if index == 0 { post.shortcode + ".jpg" } else { post.shortcode + "_" + f"{index + 1}" + ".jpg" }
    if exists_file(store.image_path(store_, post.shortcode, index)) { files += [name] }
  }
  files
}

proc render_row(vendor: store.Vendor, index: Int) -> Str {
  var external_url: Str? = null
  var biography: Str? = null
  var category: Str? = null
  var follower_count = 0.0
  if vendor.details != null {
    let details = vendor.details?
    external_url = details.external_url
    biography = details.biography
    category = details.category
    follower_count = details.follower_count
  }
  let website = safe_http_url(external_url)
  let site = if website == null { "" } else {
    let url = website?
    "<a href=\"" + fsutil.escape_html(url) + "\" target=\"_blank\" rel=\"noopener noreferrer\">" + fsutil.escape_html(url) + "</a>"
  }
  let bio = fsutil.escape_html(store.truncate_js(collapsed(biography ?? ""), 260))
  let category_text = fsutil.escape_html(category ?? "")
  let followers = if vendor.details == null or follower_count == 0.0 { "" } else { locale_number(follower_count) }
  "<tr><td>" + f"{index + 1}" + "</td><td><a href=\"https://www.instagram.com/" + fsutil.encode_uri_component(vendor.username) + "/\" target=\"_blank\" rel=\"noopener\">@" + fsutil.escape_html(vendor.username) + "</a><div class=\"bio\">" + fsutil.escape_html(vendor.full_name ?? "") + "</div></td><td>" + f"{vendor.score}" + "</td><td>" + f"{vendor.post_count}" + "</td><td>" + fsutil.escape_html(vendor.booths.join(", ")) + "</td><td>" + category_text + "</td><td>" + followers + "</td><td>" + site + "<div class=\"bio\">" + bio + "</div></td></tr>"
}

## Render index.html, vendors.html and vendors.md from stored records.
export proc render_site(store_: store.ResearchStore, posts: List[store.Post], vendors: List[store.Vendor]) -> Result[RenderedSite, Error] {
  var available: List[CardEntry] = []
  for post in posts {
    let files = image_files(store_, post)
    if !files.is_empty() { available += [CardEntry(post: post, files: files)] }
  }
  var card_parts: List[Str] = []
  for entry in available {
    let post = entry.post
    let files = entry.files
    let caption = if post.caption == null { "" } else { fsutil.escape_html(store.truncate_js(collapsed(post.caption ?? ""), 160)) }
    let author = fsutil.escape_html(post.author.full_name ?? post.author.username)
    var search_parts: List[Str] = [author, post.author.username, caption]
    for hashtag in post.hashtags { search_parts += [hashtag] }
    let search = fsutil.escape_html(search_parts.join(" ").replace("\"", with: ""))
    for index in range(files.len()) {
      let file = files[index]
      let prefix = if index > 0 { "<span>" + f"{index + 1}" + "/" + f"{files.len()}" + "</span> · " } else { "" }
      let figure = "<figure data-search=\"" + search + "\"><img loading=\"lazy\" src=\"photos/" + fsutil.escape_html(file) + "\" alt=\"" + fsutil.escape_html(author) + " — Oedo Antique Market\"><figcaption>" + prefix + "<a href=\"https://www.instagram.com/p/" + fsutil.encode_uri_component(post.shortcode) + "/\" target=\"_blank\" rel=\"noopener\">@" + fsutil.escape_html(post.author.username) + "</a> " + caption + "</figcaption></figure>"
      card_parts += [figure]
    }
  }
  let cards = card_parts.join("\n")
  let photo_count = card_parts.len()
  let index_html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Oedo Antique Market — photo research</title><style>" + STYLE + "</style></head><body>\n"
    + "<header><h1>Oedo Antique Market — photo research</h1><p class=\"meta\">" + f"{available.len()}" + " posts · " + f"{photo_count}" + " photos · <a href=\"vendors.html\">" + f"{vendors.len()}" + " vendors</a></p><input id=\"filter\" type=\"search\" placeholder=\"Filter by author, caption or hashtag\"></header>\n"
    + "<main class=\"grid\" id=\"grid\">" + cards + "</main>\n"
    + "<script>\n"
    + "const filter = document.getElementById('filter');\n"
    + "filter.addEventListener('input', () => {\n"
    + "  const needle = filter.value.trim().toLowerCase();\n"
    + "  for (const figure of document.querySelectorAll('#grid figure')) {\n"
    + "    figure.style.display = !needle || figure.dataset.search.toLowerCase().includes(needle) ? '' : 'none';\n"
    + "  }\n"
    + "});\n"
    + "</script></body></html>\n"
  var row_parts: List[Str] = []
  for index in range(vendors.len()) {
    row_parts += [render_row(vendors[index], index)]
  }
  let rows = row_parts.join("\n")
  let vendors_html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Oedo Antique Market — vendors</title><style>" + STYLE + "</style></head><body>\n"
    + "<header><h1>Oedo Antique Market — vendors &amp; antique shops</h1><p class=\"meta\"><a href=\"index.html\">Photo gallery</a> · " + f"{vendors.len()}" + " ranked accounts</p></header>\n"
    + "<table><thead><tr><th>#</th><th>Account</th><th>Score</th><th>Posts</th><th>Stall</th><th>Category</th><th>Followers</th><th>Business details</th></tr></thead><tbody>" + rows + "</tbody></table>\n"
    + "</body></html>\n"
  var markdown_lines: List[Str] = [
    "# Oedo Antique Market vendors",
    "",
    "| # | Account | Name | Score | Posts | Stall | Category | Followers | Website |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ]
  for index in range(vendors.len()) {
    let vendor = vendors[index]
    var external_url: Str? = null
    var category: Str? = null
    var follower_text = ""
    if vendor.details != null {
      let details = vendor.details?
      external_url = details.external_url
      category = details.category
      follower_text = f"{details.follower_count}"
    }
    let website = safe_http_url(external_url) ?? ""
    let full_name = (vendor.full_name ?? "").replace("|", with: "\\|")
    markdown_lines += ["| " + f"{index + 1}" + " | @" + vendor.username + " | " + full_name + " | " + f"{vendor.score}" + " | " + f"{vendor.post_count}" + " | " + vendor.booths.join(", ") + " | " + (category ?? "") + " | " + follower_text + " | " + website + " |"]
  }
  markdown_lines += [""]
  let markdown = markdown_lines.join("\n")
  let index_path = store.join_text(store_.root_text, "index.html")
  let vendors_path = store.join_text(store_.root_text, "vendors.html")
  let markdown_path = store.join_text(store_.root_text, "vendors.md")
  let mode = store.file_mode()?
  fsutil.write_atomic_text(fp"{index_path}", index_html, mode: mode)?
  fsutil.write_atomic_text(fp"{vendors_path}", vendors_html, mode: mode)?
  fsutil.write_atomic_text(fp"{markdown_path}", markdown, mode: mode)?
  RenderedSite(index_path: index_path, vendors_path: vendors_path)
}
