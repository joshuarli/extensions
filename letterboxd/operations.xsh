##! Letterboxd URL rules, film slugs and scan tokens.

use model

## The one origin the archiver requests.
export const ORIGIN = "https://letterboxd.com"
const SLUG = rx"(?i)^[a-z0-9]+(?:[-_][a-z0-9]+)*$"
const HEX = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "A", "B", "C", "D", "E", "F"]
const UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"

## A parsed URL with its origin pieces.
export type Url = {scheme: Str, host: Str, hostname: Str, path: Str, query: Str?, fragment: Str?}
type SplitMark = {before: Str, after: Str?}

pure split_mark(text: Str, mark: Str) -> SplitMark {
  let at = text.find(mark)
  return {before: text, after: null} if at == null
  {before: text.byte_slice(0, at), after: text.byte_slice(at + mark.byte_len(), text.byte_len() - at - mark.byte_len())}
}

pure normalize_path(path: Str) -> Str {
  return "/" if path == ""
  return path if "/./" not in path and "/../" not in path and !path.ends_with("/.") and !path.ends_with("/..")
  var out: List[Str] = []
  for part in path.split("/") {
    if part == "." { continue }
    if part == ".." { if out.len() > 1 { out = out[..out.len() - 1] } } else { out += [part] }
  }
  let joined = out.join("/")
  if joined == "" { "/" } else if path.ends_with("/") or path.ends_with("/.") or path.ends_with("/..") { joined + "/" } else { joined }
}

proc parse_url(input: Str, base: Str = ORIGIN) -> Result[Url, Error] {
  let base_parts = rx"^([A-Za-z][A-Za-z0-9+.-]*)://([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$".captures(base)
  fail f"Invalid base URL: {base}" if base_parts.is_empty()
  let base_scheme = base_parts[1].lower()
  let base_host = base_parts[2].lower()
  let base_path = if base_parts[3] == "" { "/" } else { base_parts[3] }
  let scheme_match = rx"^([A-Za-z][A-Za-z0-9+.-]*):".captures(input)
  var scheme = base_scheme
  var host = base_host
  var hostname = base_host.split(":")[0]
  var authority = false
  var rest = input
  if !scheme_match.is_empty() {
    scheme = scheme_match[1].lower()
    let used = scheme_match[0].byte_len()
    rest = input.byte_slice(used, input.byte_len() - used)
    fail f"Invalid URL: {input}" if !rest.starts_with("//")
    authority = true
    rest = rest.byte_slice(2, rest.byte_len() - 2)
  } else if input.starts_with("//") {
    authority = true
    rest = input.byte_slice(2, input.byte_len() - 2)
  }
  var path = ""
  if authority {
    let slash = rest.find("/")
    let q = rest.find("?")
    let h = rest.find("#")
    var end = rest.byte_len()
    if slash != null and slash < end { end = slash }
    if q != null and q < end { end = q }
    if h != null and h < end { end = h }
    let host_part = rest.byte_slice(0, end)
    let at = host_part.find("@")
    let plain = if at != null { host_part.byte_slice(at + 1, host_part.byte_len() - at - 1) } else { host_part }
    hostname = plain.split(":")[0].lower()
    var port = if ":" in plain { plain.split(":")[1] } else { "" }
    if (scheme == "https" and port == "443") or (scheme == "http" and port == "80") { port = "" }
    host = if port == "" { hostname } else { f"{hostname}:{port}" }
    rest = rest.byte_slice(end, rest.byte_len() - end)
    let fragment_part = split_mark(rest, "#")
    let query_part = split_mark(fragment_part.before, "?")
    path = normalize_path(query_part.before)
    return Url(scheme:, host:, hostname:, path:, query: query_part.after, fragment: fragment_part.after)
  }
  let fragment_part = split_mark(rest, "#")
  let query_part = split_mark(fragment_part.before, "?")
  let raw_path = query_part.before
  if raw_path == "" {
    path = base_path
  } else if raw_path.starts_with("/") {
    path = normalize_path(raw_path)
  } else {
    var slash = -1
    for index in range(base_path.byte_len()) {
      if base_path.byte_at(index) == 47 { slash = index }
    }
    let directory = if slash < 0 { "/" } else { base_path.byte_slice(0, slash + 1) }
    path = normalize_path(directory + raw_path)
  }
  Ok(Url(scheme:, host:, hostname:, path:, query: query_part.after, fragment: fragment_part.after))
}

pure url_origin(url: Url) -> Str { f"{url.scheme}://{url.host}" }

pure url_string(url: Url) -> Str {
  var out = f"{url.scheme}://{url.host}{url.path}"
  if let query = url.query { out += f"?{query}" }
  if let fragment = url.fragment { out += f"#{fragment}" }
  out
}

## Whether a film slug is a plain Letterboxd path segment.
export pure is_film_slug(slug: Str) -> Bool {
  slug.count_chars() <= 200 and SLUG.matches(slug)
}

## The public film URL for a slug.
export proc film_url_for_slug(slug: Str) -> Result[Str, Error] {
  fail f"Invalid Letterboxd film slug: {slug}" if !is_film_slug(slug)
  Ok(f"{ORIGIN}/film/{slug.lower()}/")
}

## The release-date index page for a year.
export proc films_by_earliest_release_url(year: Int) -> Result[Str, Error] {
  fail f"Invalid release year: {year}" if year < 1870 or year > 3000
  Ok(f"{ORIGIN}/films/year/{year}/by/release-earliest/")
}

pure encode_uri_component(text: Str) -> Str {
  var pieces: List[Str] = []
  for chr in text {
    if chr in UNRESERVED {
      pieces += [chr]
    } else {
      let encoded = bytes.from_text(chr)
      for index in range(encoded.len()) {
        let value = encoded.byte_at(index) ?? 0
        pieces += [f"%{HEX[value / 16]}{HEX[value % 16]}"]
      }
    }
  }
  pieces.join("")
}

## The uncached release-index fragment URL for one page of a scan.
export proc films_by_earliest_release_index_url(year: Int, page: Int, scan_token: Str) -> Result[Str, Error] {
  fail f"Invalid release year: {year}" if year < 1870 or year > 3000
  fail f"Invalid release index page: {page}" if page < 1
  fail "Invalid empty release index scan token." if scan_token.trim() == ""
  let page_part = if page == 1 { "" } else { f"page/{page}/" }
  Ok(f"{ORIGIN}/csi/films/films-browser-list/year/{year}/by/release-earliest/{page_part}?esiAllowFilters=true&scan={encode_uri_component(scan_token)}")
}

## Resolve a URL against the Letterboxd origin and refuse other origins.
export proc letterboxd_url(url: Str) -> Result[Str, Error] {
  let parts = parse_url(url)?
  fail f"Refusing to fetch outside {ORIGIN}: {url}" if url_origin(parts) != ORIGIN
  Ok(url_string(parts))
}

## Resolve an href against the Letterboxd origin, or null when it leaves it.
export proc absolute_letterboxd_url(href: Str?) -> Result[Str?, Error] {
  guard href != null and href != "" else { return Ok(null) }
  match parse_url(href) {
    Ok(parts) => Ok(if url_origin(parts) == ORIGIN { url_string(parts) } else { null })
    Err(_) => Ok(null)
  }
}

## Whether a member username is a plain Letterboxd path segment.
export pure is_member_username(username: Str) -> Bool {
  username.count_chars() <= 100 and SLUG.matches(username)
}

## The watched-films URL for a member username.
export proc watched_url(username: Str) -> Result[Str, Error] {
  fail f"Invalid Letterboxd member username: {username}" if !is_member_username(username)
  Ok(f"{ORIGIN}/{username.lower()}/films/")
}

## The paginated watched-films URL for a member username.
export proc watched_page_url(username: Str, page: Int) -> Result[Str, Error] {
  fail f"Invalid release index page: {page}" if page < 1
  Ok(f"{watched_url(username)?}page/{page}/")
}

pure csv_field(value: Str) -> Str {
  if value != "" and ("," in value or "\"" in value or "\n" in value or "\r" in value) {
    "\"" + value.replace("\"", with: "\"\"") + "\""
  } else {
    value
  }
}

## A watched CSV document, one row per entry in page order.
export pure watched_csv(entries: List[model.WatchedEntry]) -> Str {
  var out = "title,rating\n"
  for entry in entries {
    let rating = if let halves = entry.ratingHalves {
      let whole = halves / 2
      if halves % 2 == 0 { f"{whole}" } else { f"{whole}.5" }
    } else { "" }
    out += f"{csv_field(entry.title)},{csv_field(rating)}\n"
  }
  out
}

## The film slug in a Letterboxd film URL.
export proc film_key(url: Str) -> Result[Str, Error] {
  let parts = parse_url(url)?
  fail f"Film URL is outside letterboxd.com: {url}" if parts.hostname != "letterboxd.com"
  let segments = [part for part in parts.path.split("/") if part != ""]
  fail f"Unrecognized Letterboxd film URL: {url}" if segments.len() != 2 or segments[0] != "film"
  Ok(segments[1])
}

## The origin of a URL.
export proc url_origin_of(url: Str) -> Result[Str, Error] {
  let parts = parse_url(url)?
  Ok(url_origin(parts))
}

## The path of a URL.
export proc url_pathname(url: Str) -> Result[Str, Error] {
  let parts = parse_url(url)?
  Ok(parts.path)
}

## An HTTPS artwork URL resolved against Letterboxd.
export proc artwork_url(value: Str?) -> Result[Str?, Error] {
  guard value != null and value != "" else { return null }
  let parts = parse_url(value)?
  fail "Letterboxd returned a non-HTTPS artwork URL." if parts.scheme != "https"
  Ok(url_string(parts))
}

## A fresh random scan token.
export proc new_scan_token() -> Result[Str, Error] {
  let raw = random.secure_bytes(16)?
  var values: List[Int] = []
  for index in range(16) { values += [raw.byte_at(index) ?? 0] }
  values[6] = (values[6] % 16) + 64
  values[8] = (values[8] % 64) + 128
  var hex = ""
  for value in values { hex += f"{HEX[value / 16]}{HEX[value % 16]}".lower() }
  Ok(f"{hex[..8]}-{hex[8..12]}-{hex[12..16]}-{hex[16..20]}-{hex[20..]}")
}

## Reject an empty or short non-final release index page.
export proc assert_complete_release_index_page(page: model.ReleaseIndexPage, page_number: Int) -> Result[Unit, Error] {
  if page.entries.is_empty() {
    fail f"Letterboxd release index page {page_number} returned no films."
  }
  if page.hasNext and page.entries.len() != 72 {
    fail f"Letterboxd release index page {page_number} returned {page.entries.len()} films instead of 72 before the final page."
  }
  Ok(())
}
