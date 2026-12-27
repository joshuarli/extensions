##! Oedo keyword search and profile response decoding.

use browser
use fsutil
use store

## Captured keyword search initial query.
export const KEYWORD_INITIAL_QUERY = "PolarisKeywordSearchExplorePageRelayQuery"
## Captured keyword search pagination query.
export const KEYWORD_PAGINATION_QUERY = "PolarisKeywordSearchExplorePageRelayPaginationQuery"
## Captured profile content query.
export const PROFILE_PAGE_QUERY = "PolarisProfilePageContentQuery"
## Keyword search connection key.
export const SEARCH_CONNECTION_KEY = "xdt_fbsearch__top_serp_graphql"
## Keyword search page path.
export const SEARCH_PATH = "/explore/search/keyword/"

const PLACEHOLDER = rx"(?i)(?:rsrc\.php|/null\.(?:jpg|png|gif|webp))(?:$|[?#])"
const SHORTCODE = rx"^[A-Za-z0-9_-]+$"

type Candidate = {url: Str, width: Float?, height: Float?}
type Slide = {media_type: Float, candidates: List[Candidate]?}
type RawItem = {code: Str, media_type: Float, pk: Str?, user_pk: Str, username: Str, full_name: Str?, is_verified: Bool, product_type: Str?, caption: Str?, image_candidates: List[Candidate]?, carousel_media: List[Slide]?, taken_at: Float?, like_count: Float?, comment_count: Float?}

## One decoded keyword search page.
export type SearchPage = {posts: List[store.Post], cursor: Str?, has_next: Bool, skipped_videos: Int, unrecognized: Int, recognized: Bool}

proc schema_error() -> Error { error.failure("invalid response schema") }

proc need_map(value: Any) -> Result[Map[Any], Error] {
  match value.require(Map[Any]) {
    Ok(found) => found
    Err(_) => Err(schema_error())
  }
}

proc need_list(value: Any) -> Result[List[Any], Error] {
  match value.require(List[Any]) {
    Ok(found) => found
    Err(_) => Err(schema_error())
  }
}

proc need_str(value: Any) -> Result[Str, Error] {
  match value.require(Str) {
    Ok(found) => found
    Err(_) => Err(schema_error())
  }
}

proc need_num(value: Any) -> Result[Float, Error] {
  match value.require(Int) {
    Ok(found) => found.float()
    Err(_) => match value.require(Float) {
      Ok(found) => found
      Err(_) => Err(schema_error())
    }
  }
}

proc need_bool(value: Any) -> Result[Bool, Error] {
  match value.require(Bool) {
    Ok(found) => found
    Err(_) => Err(schema_error())
  }
}

proc field(map: Map[Any], key: Str) -> Any {
  if key not in map { return null }
  map.get(key) ?? null
}

proc required_str(map: Map[Any], key: Str) -> Result[Str, Error] {
  if key not in map { return Err(schema_error()) }
  need_str(map.get(key) ?? null)
}

proc optional_nullable_str(map: Map[Any], key: Str) -> Result[Str?, Error] {
  if key not in map { return null }
  let raw = map.get(key) ?? null
  if raw == null { return null }
  let value = need_str(raw)?
  value
}

proc optional_nullable_num(map: Map[Any], key: Str) -> Result[Float?, Error] {
  if key not in map { return null }
  let raw = map.get(key) ?? null
  if raw == null { return null }
  let value = need_num(raw)?
  value
}

proc optional_nullable_bool(map: Map[Any], key: Str) -> Result[Bool?, Error] {
  if key not in map { return null }
  let raw = map.get(key) ?? null
  if raw == null { return null }
  let value = need_bool(raw)?
  value
}

proc decode_candidate(value: Any) -> Result[Candidate, Error] {
  let map = need_map(value)?
  let url = required_str(map, "url")?
  var width: Float? = null
  if "width" in map {
    let raw = map.get("width") ?? null
    if raw == null { return Err(schema_error()) }
    width = need_num(raw)?
  }
  var height: Float? = null
  if "height" in map {
    let raw = map.get("height") ?? null
    if raw == null { return Err(schema_error()) }
    height = need_num(raw)?
  }
  Candidate(url: url, width: width, height: height)
}

proc decode_candidates(value: Any) -> Result[List[Candidate], Error] {
  let items = need_list(value)?
  var out: List[Candidate] = []
  for item in items { out += [decode_candidate(item)?] }
  out
}

proc decode_image_versions(map: Map[Any], key: Str) -> Result[List[Candidate]?, Error] {
  if key not in map { return null }
  let raw = map.get(key) ?? null
  if raw == null { return null }
  let versions = need_map(raw)?
  if "candidates" not in versions { return Err(schema_error()) }
  let candidates = decode_candidates(versions.get("candidates") ?? null)?
  candidates
}

type DecodedUser = {pk: Str, username: Str, full_name: Str?, is_verified: Bool}

proc decode_user(value: Any) -> Result[DecodedUser, Error] {
  let map = need_map(value)?
  let pk = required_str(map, "pk")?
  let username = required_str(map, "username")?
  let full_name = optional_nullable_str(map, "full_name")?
  let verified_raw = optional_nullable_bool(map, "is_verified")?
  DecodedUser(pk: pk, username: username, full_name: full_name, is_verified: verified_raw == true)
}

proc decode_caption(map: Map[Any], key: Str) -> Result[Str?, Error] {
  if key not in map { return null }
  let raw = map.get(key) ?? null
  if raw == null { return null }
  let caption = need_map(raw)?
  if "text" not in caption { return null }
  let text = need_str(caption.get("text") ?? null)?
  text
}

proc decode_slide(value: Any) -> Result[Slide, Error] {
  let map = need_map(value)?
  let media_type = need_num(field(map, "media_type"))?
  let candidates = decode_image_versions(map, "image_versions2")?
  Slide(media_type: media_type, candidates: candidates)
}

proc decode_slides(map: Map[Any], key: Str) -> Result[List[Slide]?, Error] {
  if key not in map { return null }
  let raw = map.get(key) ?? null
  if raw == null { return null }
  let items = need_list(raw)?
  var out: List[Slide] = []
  for item in items { out += [decode_slide(item)?] }
  out
}

proc decode_item(value: Any) -> Result[RawItem, Error] {
  let map = need_map(value)?
  let code = required_str(map, "code")?
  let media_type = need_num(field(map, "media_type"))?
  let user = decode_user(map.get("user") ?? null)?
  var pk: Str? = null
  match (map.get("pk") ?? null).require(Str) {
    Ok(found) => { pk = found }
    Err(_) => { pk = null }
  }
  let product_type = optional_nullable_str(map, "product_type")?
  let caption = decode_caption(map, "caption")?
  let image_candidates = decode_image_versions(map, "image_versions2")?
  let carousel_media = decode_slides(map, "carousel_media")?
  let taken_at = optional_nullable_num(map, "taken_at")?
  let like_count = optional_nullable_num(map, "like_count")?
  let comment_count = optional_nullable_num(map, "comment_count")?
  RawItem(code: code, media_type: media_type, pk: pk, user_pk: user.pk, username: user.username, full_name: user.full_name, is_verified: user.is_verified, product_type: product_type, caption: caption, image_candidates: image_candidates, carousel_media: carousel_media, taken_at: taken_at, like_count: like_count, comment_count: comment_count)
}

proc num_eq(value: Float?, expected: Float) -> Bool {
  value != null and value == expected
}

pure best_candidate(candidates: List[Candidate]) -> store.ImageRef? {
  var result: store.ImageRef? = null
  var area: Float = -1.0
  for candidate in candidates {
    if !candidate.url.starts_with("https://") or PLACEHOLDER.matches(candidate.url) { continue }
    let width = candidate.width ?? 0.0
    let height = candidate.height ?? 0.0
    let size = width * height
    if size <= area { continue }
    area = size
    result = store.ImageRef(url: candidate.url, width: width, height: height)
  }
  result
}

proc item_slides(item: RawItem) -> List[Slide] {
  if item.media_type == 8.0 {
    return item.carousel_media ?? []
  }
  [Slide(media_type: item.media_type, candidates: item.image_candidates)]
}

proc item_photos(item: RawItem) -> List[store.ImageRef] {
  var images: List[store.ImageRef] = []
  var seen: Map[Bool] = {}
  for slide in item_slides(item) {
    if slide.media_type == 2.0 { continue }
    let found = best_candidate(slide.candidates ?? [])
    if found == null { continue }
    let ref = found?
    if ref.url in seen { continue }
    seen[ref.url] = true
    images += [ref]
  }
  images
}

proc item_is_video(item: RawItem) -> Bool {
  if item.media_type == 2.0 { return true }
  let product = item.product_type ?? ""
  if product in ["clips", "igtv", "reel"] { return true }
  if item.media_type == 8.0 {
    let slides = item.carousel_media ?? []
    if slides.is_empty() { return false }
    for slide in slides {
      if slide.media_type != 2.0 { return false }
    }
    return true
  }
  false
}

pure tag_values(caption: Str, pattern: Regex) -> List[Str] {
  var seen: Map[Bool] = {}
  var out: List[Str] = []
  for found in pattern.find(caption) {
    let captured = pattern.captures(found.text)
    if captured.len() < 2 { continue }
    let value = captured[1]
    if value != "" and value not in seen {
      seen[value] = true
      out += [value]
    }
  }
  out
}

## Hashtags in caption text, in first-seen order.
export pure extract_hashtags(caption: Str?) -> List[Str] {
  if caption == null { return [] }
  tag_values(caption?, rx"#([A-Za-z0-9_\u3000-\u9fff]+)")
}

## Mentions in caption text, in first-seen order.
export pure extract_mentions(caption: Str?) -> List[Str] {
  if caption == null { return [] }
  tag_values(caption?, rx"@([A-Za-z0-9_.]+)")
}

proc unrecognized_page() -> SearchPage {
  let posts: List[store.Post] = []
  SearchPage(posts: posts, cursor: null, has_next: false, skipped_videos: 0, unrecognized: 1, recognized: false)
}

proc empty_page() -> SearchPage {
  let posts: List[store.Post] = []
  SearchPage(posts: posts, cursor: null, has_next: false, skipped_videos: 0, unrecognized: 0, recognized: true)
}

type SerpEdge = {items: List[Any]}
type Serp = {edges: List[SerpEdge], has_next: Bool, end_cursor: Str?}

type PageInfo = {has_next: Bool, end_cursor: Str?}

proc decode_page_info(map: Map[Any]) -> Result[PageInfo, Error] {
  if "page_info" not in map { return PageInfo(has_next: false, end_cursor: null) }
  let raw = map.get("page_info") ?? null
  if raw == null { return Err(schema_error()) }
  let info = need_map(raw)?
  if "has_next_page" not in info or "end_cursor" not in info { return Err(schema_error()) }
  let has_next = need_bool(info.get("has_next_page") ?? null)?
  let cursor_raw = info.get("end_cursor") ?? null
  var end_cursor: Str? = null
  if cursor_raw != null { end_cursor = need_str(cursor_raw)? }
  PageInfo(has_next: has_next, end_cursor: end_cursor)
}

proc decode_serp(raw: Any) -> Result[Serp, Error] {
  let map = need_map(raw)?
  if "edges" not in map { return Err(schema_error()) }
  let edges_raw = need_list(map.get("edges") ?? null)?
  var edges: List[SerpEdge] = []
  for edge_value in edges_raw {
    let edge = need_map(edge_value)?
    if "node" not in edge { return Err(schema_error()) }
    let node = need_map(edge.get("node") ?? null)?
    var items: List[Any] = []
    if "items" in node {
      let raw_items = node.get("items") ?? null
      if raw_items == null { return Err(schema_error()) }
      items = need_list(raw_items)?
    }
    edges += [SerpEdge(items: items)]
  }
  let info = decode_page_info(map)?
  Serp(edges: edges, has_next: info.has_next, end_cursor: info.end_cursor)
}

## Decode one keyword search response data object.
export proc parse_search_data(data: Map[Any], query: Str) -> SearchPage {
  if SEARCH_CONNECTION_KEY not in data { return unrecognized_page() }
  let raw = data.get(SEARCH_CONNECTION_KEY) ?? null
  if raw == null { return empty_page() }
  let serp = match try { decode_serp(raw)? } {
    Ok(found) => found
    Err(_) => { return unrecognized_page() }
  }
  var posts: List[store.Post] = []
  var seen: Map[Bool] = {}
  var skipped_videos = 0
  var unrecognized = 0
  for edge in serp.edges {
    for raw_item in edge.items {
      let decoded = match try { decode_item(raw_item)? } {
        Ok(found) => found
        Err(_) => {
          unrecognized += 1
          continue
        }
      }
      if !SHORTCODE.matches(decoded.code) {
        unrecognized += 1
        continue
      }
      if item_is_video(decoded) {
        skipped_videos += 1
        continue
      }
      let images = item_photos(decoded)
      if images.is_empty() {
        skipped_videos += 1
        continue
      }
      if decoded.code in seen { continue }
      seen[decoded.code] = true
      let caption = decoded.caption
      let post = store.Post(
        shortcode: decoded.code,
        media_id: decoded.pk,
        author: store.Author(id: decoded.user_pk, username: decoded.username, full_name: decoded.full_name, is_verified: decoded.is_verified),
        caption: caption,
        hashtags: extract_hashtags(caption),
        mentions: extract_mentions(caption),
        taken_at: decoded.taken_at,
        like_count: decoded.like_count ?? 0.0,
        comment_count: decoded.comment_count ?? 0.0,
        post_type: if images.len() > 1 { "carousel" } else { "photo" },
        images: images,
        source_query: query,
      )
      posts += [post]
    }
  }
  let cursor = serp.end_cursor
  let has_next = serp.has_next and cursor != null
  SearchPage(posts: posts, cursor: cursor, has_next: has_next, skipped_videos: skipped_videos, unrecognized: unrecognized, recognized: true)
}

## Decode one vendor profile content response data object.
export proc parse_profile_data(data: Map[Any]) -> store.ProfileDetails? {
  let raw_user = data.get("user") ?? null
  let user = match raw_user.require(Map[Any]) {
    Ok(found) => found
    Err(_) => { return null }
  }
  let id = match required_str(user, "id") { Ok(found) => found, Err(_) => { return null } }
  let username = match required_str(user, "username") { Ok(found) => found, Err(_) => { return null } }
  let full_name = match optional_nullable_str(user, "full_name") { Ok(found) => found, Err(_) => { return null } }
  let biography = match optional_nullable_str(user, "biography") { Ok(found) => found, Err(_) => { return null } }
  let external_url = match optional_nullable_str(user, "external_url") { Ok(found) => found, Err(_) => { return null } }
  let category = match optional_nullable_str(user, "category") { Ok(found) => found, Err(_) => { return null } }
  let is_business = match optional_nullable_bool(user, "is_business") { Ok(found) => found, Err(_) => { return null } }
  let is_professional = match optional_nullable_bool(user, "is_professional_account") { Ok(found) => found, Err(_) => { return null } }
  let is_verified = match optional_nullable_bool(user, "is_verified") { Ok(found) => found, Err(_) => { return null } }
  let follower_count = match optional_nullable_num(user, "follower_count") { Ok(found) => found, Err(_) => { return null } }
  let city = match optional_nullable_str(user, "city_name") { Ok(found) => found, Err(_) => { return null } }
  let address = match optional_nullable_str(user, "address_street") { Ok(found) => found, Err(_) => { return null } }
  store.ProfileDetails(
    id: id,
    username: username,
    full_name: full_name,
    biography: biography,
    external_url: external_url,
    category: category,
    is_business: is_business == true or is_professional == true,
    is_verified: is_verified == true,
    follower_count: follower_count ?? 0.0,
    city: city,
    address: address,
  )
}

pure form_component(value: Str) -> Str {
  let raw = bytes.from_text(value)
  let safe = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._"
  let hex = "0123456789ABCDEF"
  var out = ""
  for index in range(raw.len()) {
    let byte = raw.byte_at(index) ?? 0
    if byte == 32 {
      out += "+"
      continue
    }
    let letter = if byte < 128 { safe.find(bytes.from_ints([byte]).utf8() ?? "") != null } else { false }
    if letter {
      out += bytes.from_ints([byte]).utf8() ?? ""
    } else {
      out += "%" + hex[byte / 16..byte / 16 + 1] + hex[byte % 16..byte % 16 + 1]
    }
  }
  out
}

## The keyword search page URL.
export proc search_url(query: Str) -> Str {
  browser.origin_base() + SEARCH_PATH + "?q=" + form_component(query)
}

## The profile page URL.
export proc profile_url(username: Str) -> Str {
  browser.origin_base() + "/" + fsutil.encode_uri_component(username) + "/"
}

## Encode a decoded search page as JSON.stringify writes it.
export pure encode_search_page(page: SearchPage) -> Str {
  var posts: List[Str] = []
  for post in page.posts { posts += [store.encode_post(post)] }
  "{\"posts\":[" + posts.join(",") + "],\"cursor\":" + (if page.cursor == null { "null" } else { fsutil.json_string(page.cursor ?? "") }) + ",\"hasNext\":" + (if page.has_next { "true" } else { "false" }) + ",\"skippedVideos\":" + f"{page.skipped_videos}" + ",\"unrecognized\":" + f"{page.unrecognized}" + ",\"recognized\":" + (if page.recognized { "true" } else { "false" }) + "}"
}
