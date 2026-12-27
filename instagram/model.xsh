##! Instagram timeline records, media selection, checkpoints and HQ metadata.

use fsutil

## One archived post record.
export type Post = Map[Any]
## One archived media reference.
export type MediaRef = Map[Any]
## One legacy per-collection state document.
export type CollectionState = Map[Any]

const COLLECTION_FORMAT = "instagram-archive-collection"
const COLLECTION_VERSION = 1
const SHORTCODE = rx"^[A-Za-z0-9_-]+$"
const PLACEHOLDER = rx"(?i)(?:rsrc\.php|/null\.(?:jpg|png|gif|webp))(?:$|[?#])"
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

## A JSON object value, or an empty map for anything else.
export pure object(value: Any) -> Map[Any] {
  match value.require(Map[Any]) {
    Ok(found) => found
    Err(_) => {
      let empty: Map[Any] = {}
      empty
    }
  }
}

## A JSON array value, or an empty list for anything else.
export pure array(value: Any) -> List[Any] {
  match value.require(List[Any]) {
    Ok(found) => found
    Err(_) => {
      let empty: List[Any] = []
      empty
    }
  }
}

## A JSON string value, or null for anything else.
export pure as_text(value: Any) -> Str? {
  match value.require(Str) {
    Ok(found) => found
    Err(_) => null
  }
}

## A nonempty string field, or null.
export pure field_text(value: Any, key: Str) -> Str? {
  let found = as_text(json.get(value, [key], null))
  if found == null or found == "" { return null }
  found
}

## A JSON number as a Float, or null for anything else.
export pure numeric(value: Any) -> Float? {
  match value.require(Int) {
    Ok(found) => found.float()
    Err(_) => match value.require(Float) {
      Ok(found) => found
      Err(_) => null
    }
  }
}

## Whether a JSON number equals the expected value.
export pure number_equal(value: Any, expected: Float) -> Bool {
  let found = numeric(value)
  found != null and found == expected
}

pure raw_number(value: Any) -> Any {
  if numeric(value) != null { return value }
  0
}

pure area(width: Any, height: Any) -> Float {
  (numeric(width) ?? 0.0) * (numeric(height) ?? 0.0)
}

pure best(variants: Any, kind: Str) -> MediaRef? {
  var best_ref: MediaRef? = null
  var best_area: Float = -1.0
  let items = array(variants)
  for item in items {
    let node = object(item)
    let url = field_text(node, "url")
    continue if url == null or PLACEHOLDER.matches(url)
    let size = area(json.get(node, ["width"], null), json.get(node, ["height"], null))
    continue if size <= best_area
    best_area = size
    let ref: MediaRef = {url: url, kind: kind, width: raw_number(json.get(node, ["width"], null)), height: raw_number(json.get(node, ["height"], null))}
    best_ref = ref
  }
  best_ref
}

pure caption_of(node: Map[Any]) -> Str? {
  let caption = object(json.get(node, ["caption"], null))
  let direct = field_text(caption, "text")
  if direct != null { return direct }
  let edges = array(json.get(object(json.get(node, ["edge_media_to_caption"], null)), ["edges"], null))
  if edges.is_empty() { return null }
  let first = object(json.get(edges[0], ["node"], null))
  field_text(first, "text")
}

## Parse one timeline node. A recognized post without usable media fails unless allowed.
export pure parse_timeline_node(raw: Any, username_hint: Str? = null, allow_missing_media = false) -> Result[Post?, Error] {
  if raw == null { return null }
  if raw.require(Map[Any]) is Err(_) { return null }
  let node = object(raw)
  let shortcode = field_text(node, "code")
  if shortcode == null { return null }
  fail "Unrecognized shortcode in timeline node." unless SHORTCODE.matches(shortcode)
  let owner = object(json.get(node, ["user"], null))
  var username: Str? = field_text(owner, "username")
  if username == null { username = username_hint }
  let caption = caption_of(node)
  let carousel = array(json.get(node, ["carousel_media"], null))
  var media: List[Any] = []
  if number_equal(json.get(node, ["media_type"], null), 8.0) or ! carousel.is_empty() {
    for child in carousel {
      let item = object(child)
      let ref = if number_equal(json.get(item, ["media_type"], null), 2.0) {
        best(json.get(item, ["video_versions"], null), "video")
      } else {
        best(json.get(object(json.get(item, ["image_versions2"], null)), ["candidates"], null), "image")
      }
      if ref != null { media += [ref] }
    }
    fail f"Carousel {shortcode} had no usable media." if media.is_empty() and !allow_missing_media
    let out: Post = {shortcode: shortcode, username: username, postType: "carousel", caption: caption, media: media}
    return out
  }
  let product = as_text(json.get(node, ["product_type"], null)) ?? ""
  let is_video = number_equal(json.get(node, ["media_type"], null), 2.0) or product == "clips" or product == "igtv" or ! array(json.get(node, ["video_versions"], null)).is_empty()
  let ref = if is_video {
    best(json.get(node, ["video_versions"], null), "video")
  } else {
    best(json.get(object(json.get(node, ["image_versions2"], null)), ["candidates"], null), "image")
  }
  fail f"Post {shortcode} had no usable media." if ref == null and !allow_missing_media
  let post_type = if is_video { "video" } else { "image" }
  if ref == null {
    let out: Post = {shortcode: shortcode, username: username, postType: post_type, caption: caption, media: media}
    return out
  }
  let out: Post = {shortcode: shortcode, username: username, postType: post_type, caption: caption, media: [ref]}
  out
}

## Parse every node of a profile timeline page.
export pure parse_timeline_page(raw: List[Any], username_hint: Str? = null) -> Result[List[Post], Error] {
  var posts: List[Post] = []
  for node in raw {
    let post = parse_timeline_node(node, username_hint)?
    fail "Timeline page contained an unrecognized node." if post == null
    posts += [post]
  }
  posts
}

## Parse every node of a tagged timeline page, allowing thumbnails to resolve later.
export pure parse_tagged_page(raw: List[Any], username_hint: Str? = null) -> Result[List[Post], Error] {
  var posts: List[Post] = []
  for node in raw {
    let post = parse_timeline_node(node, username_hint, true)?
    fail "Tagged page contained an unrecognized node." if post == null
    posts += [post]
  }
  posts
}

## Media references of a post.
export pure media_list(post: Post) -> List[Any] {
  array(json.get(post, ["media"], null))
}

pure extension_ref(ref: MediaRef) -> Str {
  if as_text(json.get(ref, ["kind"], null)) == "video" { ".mp4" } else { ".jpg" }
}

## Stable filenames of a post's media relative to the collection media directory.
export pure media_paths(post: Post) -> List[Str] {
  let media = media_list(post)
  let shortcode = as_text(json.get(post, ["shortcode"], null)) ?? ""
  if media.len() == 1 { return [shortcode + extension_ref(object(media[0]))] }
  var out: List[Str] = []
  for index in range(media.len()) {
    out += [f"{shortcode}_{index + 1}{extension_ref(object(media[index]))}"]
  }
  out
}

## One download job per media reference.
export pure media_jobs(post: Post) -> List[Map[Any]] {
  let media = media_list(post)
  let paths = media_paths(post)
  let shortcode = as_text(json.get(post, ["shortcode"], null)) ?? ""
  var out: List[Map[Any]] = []
  for index in range(media.len()) {
    let job: Map[Any] = {shortcode: shortcode, index: index, ref: object(media[index]), path: paths[index]}
    out += [job]
  }
  out
}

## Whether every media file of the post is present.
export pure is_post_complete(post: Post, present: Map[Bool]) -> Bool {
  if media_list(post).is_empty() { return false }
  for path in media_paths(post) {
    if path not in present { return false }
  }
  true
}

## Total number of media references.
export pure count_media(posts: List[Post]) -> Int {
  var total = 0
  for post in posts { total += media_list(post).len() }
  total
}

## Decode a legacy collection state.json. Malformed input returns null.
export pure decode_collection(text: Str) -> CollectionState? {
  let decoded = json.decode(text)
  if decoded is Err(_) { return null }
  let value = decoded ?? null
  let root = value.require(Map[Any])
  if root is Err(_) { return null }
  let state = root?
  if field_text(state, "format") != COLLECTION_FORMAT { return null }
  if !number_equal(json.get(state, ["version"], null), COLLECTION_VERSION.float()) { return null }
  let kind = as_text(json.get(state, ["kind"], null))
  if kind == null or kind not in ["profile", "saved", "tagged"] { return null }
  let key = as_text(json.get(state, ["key"], null))
  if key == null { return null }
  if !("cursor" in state) { return null }
  let cursor_raw = json.get(state, ["cursor"], null)
  var cursor: Str? = null
  if cursor_raw != null {
    cursor = as_text(cursor_raw)
    if cursor == null { return null }
  }
  let complete_raw = json.get(state, ["complete"], null).require(Bool)
  if complete_raw is Err(_) { return null }
  if !("membership" in state) { return null }
  let members_raw = state.get("membership") ?? null
  let members = members_raw.require(Map[Any])
  if members is Err(_) { return null }
  var membership: Map[Any] = {}
  for name in members?.keys() {
    let record = json.get(members_raw, [name], null).require(Map[Any])
    if record is Err(_) { return null }
    let entry = record?
    let shortcode = as_text(json.get(entry, ["shortcode"], null))
    if shortcode == null { return null }
    if !("username" in entry) { return null }
    let user_raw = json.get(entry, ["username"], null)
    var username: Str? = null
    if user_raw != null {
      username = as_text(user_raw)
      if username == null { return null }
    }
    let post_type = as_text(json.get(entry, ["postType"], null))
    if post_type == null or post_type not in ["image", "video", "carousel"] { return null }
    let captured = as_text(json.get(entry, ["capturedAt"], null))
    if captured == null { return null }
    let member_complete = json.get(entry, ["complete"], null).require(Bool)
    if member_complete is Err(_) { return null }
    let record_out: Map[Any] = {shortcode: shortcode, username: username, postType: post_type, capturedAt: captured, complete: member_complete?}
    membership[name] = record_out
  }
  let out: CollectionState = {format: COLLECTION_FORMAT, version: COLLECTION_VERSION, kind: kind, key: key, cursor: cursor, complete: complete_raw?, membership: membership}
  out
}

## An empty legacy collection state.
export pure empty_collection(kind: Str, key: Str) -> CollectionState {
  let out: CollectionState = {format: COLLECTION_FORMAT, version: COLLECTION_VERSION, kind: kind, key: key, cursor: null, complete: false, membership: {}}
  out
}

## Encode a legacy collection state as JSON.stringify(state, null, 2) does.
export pure encode_collection(state: CollectionState) -> Str {
  let format = as_text(json.get(state, ["format"], null)) ?? COLLECTION_FORMAT
  let version_raw = json.get(state, ["version"], null)
  let version = match version_raw.require(Int) {
    Ok(found) => found
    Err(_) => COLLECTION_VERSION
  }
  let kind = as_text(json.get(state, ["kind"], null)) ?? ""
  let key = as_text(json.get(state, ["key"], null)) ?? ""
  let cursor = as_text(json.get(state, ["cursor"], null))
  let complete = match json.get(state, ["complete"], null).require(Bool) {
    Ok(found) => found
    Err(_) => false
  }
  let members = object(json.get(state, ["membership"], null))
  let names = members.keys()
  var lines: List[Str] = [
    "{",
    f"  \"format\": {fsutil.json_string(format)},",
    f"  \"version\": {version},",
    f"  \"kind\": {fsutil.json_string(kind)},",
    f"  \"key\": {fsutil.json_string(key)},",
    f"  \"cursor\": {if cursor == null { "null" } else { fsutil.json_string(cursor) }},",
    f"  \"complete\": {if complete { "true" } else { "false" }},",
  ]
  if names.is_empty() {
    lines += ["  \"membership\": {}"]
  } else {
    lines += ["  \"membership\": {"]
    for index in range(names.len()) {
      let name = names[index]
      let entry = object(members.get(name) ?? null)
      let shortcode = as_text(json.get(entry, ["shortcode"], null)) ?? ""
      let username = as_text(json.get(entry, ["username"], null))
      let post_type = as_text(json.get(entry, ["postType"], null)) ?? ""
      let captured = as_text(json.get(entry, ["capturedAt"], null)) ?? ""
      let done = match json.get(entry, ["complete"], null).require(Bool) {
        Ok(found) => found
        Err(_) => false
      }
      let comma = if index + 1 < names.len() { "," } else { "" }
      lines += [
        f"    {fsutil.json_string(name)}: {{",
        f"      \"shortcode\": {fsutil.json_string(shortcode)},",
        f"      \"username\": {if username == null { "null" } else { fsutil.json_string(username) }},",
        f"      \"postType\": {fsutil.json_string(post_type)},",
        f"      \"capturedAt\": {fsutil.json_string(captured)},",
        f"      \"complete\": {if done { "true" } else { "false" }}",
        f"    }}{comma}",
      ]
    }
    lines += ["  }"]
  }
  lines += ["}"]
  lines.join("\n") + "\n"
}

## Add or replace membership records in a collection state.
export pure with_membership(state: CollectionState, records: List[Map[Any]]) -> CollectionState {
  var membership = object(json.get(state, ["membership"], null))
  for record in records {
    let shortcode = as_text(json.get(record, ["shortcode"], null)) ?? ""
    membership[shortcode] = record
  }
  {...state, membership: membership}
}

## Decode one archived post record (PostSchema), failing on invalid fields.
export pure decode_post(value: Any) -> Result[Post, Error] {
  let node = value.require(Map[Any])
  if node is Err(_) { fail "Invalid archived post record." }
  let post = node?
  let shortcode = as_text(json.get(post, ["shortcode"], null))
  fail "Invalid archived post record: missing shortcode." if shortcode == null
  if !("username" in post) { fail "Invalid archived post record: missing username." }
  let user_raw = json.get(post, ["username"], null)
  var username: Str? = null
  if user_raw != null {
    username = as_text(user_raw)
    fail "Invalid archived post record: invalid username." if username == null
  }
  let post_type = as_text(json.get(post, ["postType"], null))
  fail "Invalid archived post record: invalid postType." if post_type == null or post_type not in ["image", "video", "carousel"]
  if !("caption" in post) { fail "Invalid archived post record: missing caption." }
  let caption_raw = json.get(post, ["caption"], null)
  var caption: Str? = null
  if caption_raw != null {
    caption = as_text(caption_raw)
    fail "Invalid archived post record: invalid caption." if caption == null
  }
  let media_raw = json.get(post, ["media"], null).require(List[Any])
  fail "Invalid archived post record: invalid media." if media_raw is Err(_)
  var media: List[Any] = []
  for item in media_raw? {
    let ref = item.require(Map[Any])
    fail "Invalid archived post record: invalid media reference." if ref is Err(_)
    let node_ref = ref?
    let url = as_text(json.get(node_ref, ["url"], null))
    fail "Invalid archived post record: invalid media url." if url == null
    let kind = as_text(json.get(node_ref, ["kind"], null))
    fail "Invalid archived post record: invalid media kind." if kind == null or kind not in ["image", "video"]
    let width = json.get(node_ref, ["width"], null)
    let height = json.get(node_ref, ["height"], null)
    fail "Invalid archived post record: invalid media size." if numeric(width) == null or numeric(height) == null
    let media_ref: Map[Any] = {url: url, kind: kind, width: width, height: height}
    media += [media_ref]
  }
  let out: Post = {shortcode: shortcode, username: username, postType: post_type, caption: caption, media: media}
  out
}

pure valid_optional_number(node: Map[Any], key: Str) -> Bool {
  if !(key in node) { return true }
  numeric(node.get(key) ?? null) != null
}

pure valid_candidate(value: Any) -> Bool {
  let found = value.require(Map[Any])
  if found is Err(_) { return false }
  let node = found?
  if as_text(json.get(node, ["url"], null)) == null { return false }
  valid_optional_number(node, "width") and valid_optional_number(node, "height")
}

pure valid_candidates(value: Any) -> Bool {
  let found = value.require(List[Any])
  if found is Err(_) { return false }
  for item in found? {
    if !valid_candidate(item) { return false }
  }
  true
}

pure valid_media_fields(node: Map[Any]) -> Bool {
  if "image_versions2" in node {
    let images = node.get("image_versions2") ?? null
    if images != null {
      let map = images.require(Map[Any])
      if map is Err(_) { return false }
      let fields = map?
      if !("candidates" in fields) { return false }
      if !valid_candidates(fields.get("candidates") ?? null) { return false }
    }
  }
  if "video_versions" in node {
    let videos = node.get("video_versions") ?? null
    if videos != null {
      let list = videos.require(List[Any])
      if list is Err(_) { return false }
      if !valid_candidates(videos) { return false }
    }
  }
  true
}

pure valid_web_item(raw: Any) -> Bool {
  let found = raw.require(Map[Any])
  if found is Err(_) { return false }
  let item = found?
  if as_text(json.get(item, ["code"], null)) == null { return false }
  if !valid_media_fields(item) { return false }
  if "carousel_media" in item {
    let carousel = item.get("carousel_media") ?? null
    if carousel != null {
      let list = carousel.require(List[Any])
      if list is Err(_) { return false }
      for entry in list? {
        let map = entry.require(Map[Any])
        if map is Err(_) { return false }
        if !valid_media_fields(map?) { return false }
      }
    }
  }
  true
}

pure find_web_item(value: Any, shortcode: Str) -> Any {
  let list_result = value.require(List[Any])
  if list_result is Ok(_) {
    for child in list_result? {
      let found = find_web_item(child, shortcode)
      if found != null { return found }
    }
    return null
  }
  let node_result = value.require(Map[Any])
  if node_result is Ok(_) {
    let node = node_result?
    for key in node.keys() {
      let child = node.get(key) ?? null
      if key == "xdt_api__v1__media__shortcode__web_info" {
        let web_result = child.require(Map[Any])
        if web_result is Ok(_) {
          let web = web_result?
          for item_key in web.keys() {
            if item_key != "items" { continue }
            let items = web.get(item_key) ?? null
            let items_result = items.require(List[Any])
            if items_result is Ok(_) {
              for item in items_result? {
                let entry_result = item.require(Map[Any])
                if entry_result is Ok(_) {
                  let code = as_text(json.get(entry_result?, ["code"], null))
                  if code == shortcode { return item }
                }
              }
            }
          }
        }
      }
      let found = find_web_item(child, shortcode)
      if found != null { return found }
    }
  }
  null
}

pure best_page_media(candidates: Any, kind: Str) -> Map[Any]? {
  var result: Map[Any]? = null
  var best_area: Float = -1.0
  let list = array(candidates)
  for candidate in list {
    let node = object(candidate)
    let url = as_text(json.get(node, ["url"], null)) ?? ""
    continue if !url.starts_with("https://")
    let width = numeric(json.get(node, ["width"], null)) ?? 0.0
    let height = numeric(json.get(node, ["height"], null)) ?? 0.0
    let size = width * height
    continue if size <= best_area
    best_area = size
    let ref: Map[Any] = {url: url, kind: kind, width: raw_number(json.get(node, ["width"], null)), height: raw_number(json.get(node, ["height"], null))}
    result = ref
  }
  result
}

pure entry_media(entry: Map[Any]) -> Map[Any]? {
  let videos = array(json.get(entry, ["video_versions"], null))
  if !videos.is_empty() { return best_page_media(videos, "video") }
  let images = object(json.get(entry, ["image_versions2"], null))
  best_page_media(json.get(images, ["candidates"], null), "image")
}

## Resolve post media from the embedded Relay web-info scripts, one best candidate per slide.
export pure parse_post_media(scripts: List[Str], shortcode: Str) -> List[Map[Any]] {
  for script in scripts {
    let decoded = json.decode(script)
    if decoded is Err(_) { continue }
    let payload = decoded ?? null
    let raw = find_web_item(payload, shortcode)
    if raw == null { continue }
    if !valid_web_item(raw) { continue }
    let item = object(raw)
    let carousel = if "carousel_media" in item { item.get("carousel_media") ?? null } else { null }
    var slides: List[Any] = []
    if carousel == null { slides = [raw] } else { slides = array(carousel) }
    var seen: Map[Bool] = {}
    var media: List[Map[Any]] = []
    for slide in slides {
      let resolved = entry_media(object(slide))
      if resolved == null { continue }
      let url = as_text(json.get(resolved, ["url"], null)) ?? ""
      if url in seen { continue }
      seen[url] = true
      media += [resolved]
    }
    if !media.is_empty() { return media }
  }
  let out: List[Map[Any]] = []
  out
}

## Convert a shortcode to the numeric media id with JavaScript number arithmetic.
export pure shortcode_to_media_id(shortcode: Str) -> Result[Str, Error] {
  let length = shortcode.count_chars()
  let value = if length > 28 { shortcode[..length - 28] } else { shortcode }
  fail "Invalid Instagram shortcode." if value.is_empty()
  var result: Float = 0.0
  for character in value {
    let digit = ALPHABET.find(character)
    fail "Invalid Instagram shortcode." if digit == null or digit >= 64
    result = result * 64.0 + (digit ?? 0).float()
  }
  f"{result}"
}

pure attribute(attrs: Str, name: Str) -> Str {
  let compiled = regex.compile(f"{name}=\"([^\"]*)\"")
  if compiled is Err(_) { return "" }
  let found = compiled?.captures(attrs)
  if found.len() > 1 { found[1] } else { "" }
}

pure number_or_zero(text: Str) -> Float {
  let parsed = text.parse_float()
  if parsed is Err(_) { return 0.0 }
  let value = parsed?
  if value != value { return 0.0 }
  value
}

type DashTrack = {url: Str, area: Float, bandwidth: Float}

## Select the largest video representation and the audio representation from a DASH manifest.
export pure parse_dash_tracks(manifest: Str) -> Map[Any]? {
  var video: DashTrack? = null
  var audio: DashTrack? = null
  for found in rx"(?s)<Representation([^>]*)>(.*?)</Representation>".find(manifest) {
    let pattern = rx"(?s)<Representation([^>]*)>(.*?)</Representation>"
    let captured = pattern.captures(found.text)
    if captured.len() < 3 { continue }
    let attrs = captured[1]
    let body = captured[2]
    let url_match = rx"<BaseURL>([^<]+)</BaseURL>".captures(body)
    let url = if url_match.len() > 1 { url_match[1].trim() } else { "" }
    continue if !url.starts_with("https://")
    let codecs = attribute(attrs, "codecs")
    let bandwidth = number_or_zero(attribute(attrs, "bandwidth"))
    if codecs.starts_with("mp4a") or attribute(attrs, "mimeType").find("audio") != null {
      let current_audio = audio
      if current_audio == null or bandwidth > current_audio.bandwidth {
        audio = DashTrack(url: url, area: 0.0, bandwidth: bandwidth)
      }
      continue
    }
    let width = number_or_zero(attribute(attrs, "width"))
    let height = number_or_zero(attribute(attrs, "height"))
    let size = width * height
    continue if size == 0.0
    let current_video = video
    if current_video == null {
      video = DashTrack(url: url, area: size, bandwidth: bandwidth)
    } else if size > current_video.area or (size == current_video.area and bandwidth > current_video.bandwidth) {
      video = DashTrack(url: url, area: size, bandwidth: bandwidth)
    }
  }
  if video == null or audio == null { return null }
  let video_url = video?.url ?? ""
  let audio_url = audio?.url ?? ""
  let out: Map[Any] = {videoUrl: video_url, audioUrl: audio_url}
  out
}
