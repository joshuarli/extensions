##! Oedo researcher records, JSON codecs, archive files and locking.

use browser
use control
use failures
use fsutil

## One photo reference.
export type ImageRef = {url: Str, width: Float, height: Float}
## Post author identity.
export type Author = {id: Str, username: Str, full_name: Str?, is_verified: Bool}
## One archived research post.
export type Post = {shortcode: Str, media_id: Str?, author: Author, caption: Str?, hashtags: List[Str], mentions: List[Str], taken_at: Float?, like_count: Float, comment_count: Float, post_type: Str, images: List[ImageRef], source_query: Str}
## Decoded profile details of a vendor.
export type ProfileDetails = {id: Str, username: Str, full_name: Str?, biography: Str?, external_url: Str?, category: Str?, is_business: Bool, is_verified: Bool, follower_count: Float, city: Str?, address: Str?}
## One ranked vendor record.
export type Vendor = {username: Str, id: Str, full_name: Str?, score: Float, reasons: List[Str], post_count: Int, total_likes: Float, sample_captions: List[Str], booths: List[Str], hashtags: List[Str], details: ProfileDetails?}
## A captured GraphQL query form.
export type CapturedQuery = {doc_id: Str, friendly: Str, variables: Map[Any], variable_order: List[Str]}
## One query cursor checkpoint.
export type QueryState = {cursor: Str?, pages: Int, done: Bool}
## One query entry in state order.
export type QueryEntry = {query: Str, state: QueryState}
## The persisted research state.
export type ResearchState = {queries: List[QueryEntry], profile_query: CapturedQuery?, posts: Int, images: Int, skipped_videos: Int, vendors: Int}
## A parked or running job marker.
export type Job = {state: Str, reason: Str, message: Str, operation: Str, posts: Int, parked_at: Str, legacy: Bool}
## Paths and display text of one research output root.
export type ResearchStore = {root_text: Str, root: Path, media_text: Str, media_dir: Path, posts_path: Path, vendors_path: Path, state_path: Path, job_path: Path, lock_path: Path}
## The outcome of downloading one photo.
export type PhotoFetch = {status: Str, message: Str}

## Trim text as JavaScript's String.prototype.trim.
export pure trim_js(text: Str) -> Str {
  let left = rx"^\s+".replace(text, with: "")
  rx"\s+$".replace(left, with: "")
}

pure code_units(character: Str) -> Int {
  if (character.ord() ?? 0) > 65535 { 2 } else { 1 }
}

## Slice from the start by JavaScript UTF-16 code units.
export pure truncate_js(text: Str, limit: Int) -> Str {
  if limit <= 0 { return "" }
  var out = ""
  var used = 0
  for character in text {
    let units = code_units(character)
    if used + units <= limit {
      out += character
      used += units
    } else if used < limit {
      out += "\u{FFFD}"
      used = limit
      break
    } else {
      break
    }
  }
  out
}

## Round one decimal place as JavaScript's Math.round(value * 10) / 10.
export pure round_tenth(value: Float) -> Float {
  ((value * 10.0 + 0.5).floor() ?? 0).float() / 10.0
}

## Join two path texts and normalize them as node:path's join does.
export pure join_text(base: Str, child: Str) -> Str {
  let combined = if base == "" { child } else if child == "" { base } else { base + "/" + child }
  let absolute = combined.starts_with("/")
  var parts: List[Str] = []
  for part in combined.split("/") {
    if part == "" or part == "." { continue }
    if part == ".." {
      if !parts.is_empty() and parts[parts.len() - 1] != ".." {
        parts = parts[..parts.len() - 1]
      } else if !absolute {
        parts += [".."]
      }
      continue
    }
    parts += [part]
  }
  let joined = parts.join("/")
  if absolute { "/" + joined } else if joined == "" { "." } else { joined }
}

## Build the store paths for one output root and relative media directory.
export proc research_store(root_text: Str, media_name: Str) -> Result[ResearchStore, Error] {
  let media_text = join_text(root_text, media_name)
  let posts_text = join_text(root_text, "posts.jsonl")
  let vendors_text = join_text(root_text, "vendors.jsonl")
  let state_text = join_text(root_text, "state.json")
  let job_text = join_text(root_text, "job.json")
  let lock_text = join_text(root_text, "run.lock")
  ResearchStore(
    root_text: root_text,
    root: fp"{root_text}",
    media_text: media_text,
    media_dir: fp"{media_text}",
    posts_path: fp"{posts_text}",
    vendors_path: fp"{vendors_text}",
    state_path: fp"{state_text}",
    job_path: fp"{job_text}",
    lock_path: fp"{lock_text}",
  )
}

## Create the output root and media directory.
export proc init_store(store: ResearchStore) -> Result[Unit, Error] {
  store.root.mkdir()?
  store.media_dir.mkdir()?
  Ok(())
}

## The 0666 file mode under the current umask.
export proc file_mode() -> Result[Int, Error] {
  let mask = fs.umask()?
  (0o666).word_and((0o777).word_xor(mask))
}

proc spaces(count: Int) -> Str { " ".repeat(count) ?? "" }

pure null_text(value: Str?) -> Str {
  if value == null { "null" } else { fsutil.json_string(value ?? "") }
}

pure bool_text(value: Bool) -> Str { if value { "true" } else { "false" } }

pure text_list(values: List[Str]) -> Str {
  var parts: List[Str] = []
  for value in values { parts += [fsutil.json_string(value)] }
  "[" + parts.join(",") + "]"
}

pure encode_image_ref(ref: ImageRef) -> Str {
  "{\"url\":" + fsutil.json_string(ref.url) + ",\"width\":" + f"{ref.width}" + ",\"height\":" + f"{ref.height}" + "}"
}

pure encode_author(author: Author) -> Str {
  "{\"id\":" + fsutil.json_string(author.id) + ",\"username\":" + fsutil.json_string(author.username) + ",\"fullName\":" + null_text(author.full_name) + ",\"isVerified\":" + bool_text(author.is_verified) + "}"
}

pure encode_post_images(images: List[ImageRef]) -> Str {
  var parts: List[Str] = []
  for image in images { parts += [encode_image_ref(image)] }
  "[" + parts.join(",") + "]"
}

## Encode one post record as JSON.stringify writes it.
export pure encode_post(post: Post) -> Str {
  "{\"shortcode\":" + fsutil.json_string(post.shortcode)
    + ",\"mediaId\":" + null_text(post.media_id)
    + ",\"author\":" + encode_author(post.author)
    + ",\"caption\":" + null_text(post.caption)
    + ",\"hashtags\":" + text_list(post.hashtags)
    + ",\"mentions\":" + text_list(post.mentions)
    + ",\"takenAt\":" + (if post.taken_at == null { "null" } else { f"{post.taken_at ?? 0.0}" })
    + ",\"likeCount\":" + f"{post.like_count}"
    + ",\"commentCount\":" + f"{post.comment_count}"
    + ",\"postType\":" + fsutil.json_string(post.post_type)
    + ",\"images\":" + encode_post_images(post.images)
    + ",\"sourceQuery\":" + fsutil.json_string(post.source_query)
    + "}"
}

## Encode profile details as JSON.stringify writes them.
export pure encode_details(details: ProfileDetails?) -> Str {
  if details == null { return "null" }
  let found = details?
  "{\"id\":" + fsutil.json_string(found.id)
    + ",\"username\":" + fsutil.json_string(found.username)
    + ",\"fullName\":" + null_text(found.full_name)
    + ",\"biography\":" + null_text(found.biography)
    + ",\"externalUrl\":" + null_text(found.external_url)
    + ",\"category\":" + null_text(found.category)
    + ",\"isBusiness\":" + bool_text(found.is_business)
    + ",\"isVerified\":" + bool_text(found.is_verified)
    + ",\"followerCount\":" + f"{found.follower_count}"
    + ",\"city\":" + null_text(found.city)
    + ",\"address\":" + null_text(found.address)
    + "}"
}

## Encode one vendor record as JSON.stringify writes it.
export pure encode_vendor(vendor: Vendor) -> Str {
  "{\"username\":" + fsutil.json_string(vendor.username)
    + ",\"id\":" + fsutil.json_string(vendor.id)
    + ",\"fullName\":" + null_text(vendor.full_name)
    + ",\"score\":" + f"{vendor.score}"
    + ",\"reasons\":" + text_list(vendor.reasons)
    + ",\"postCount\":" + f"{vendor.post_count}"
    + ",\"totalLikes\":" + f"{vendor.total_likes}"
    + ",\"sampleCaptions\":" + text_list(vendor.sample_captions)
    + ",\"booths\":" + text_list(vendor.booths)
    + ",\"hashtags\":" + text_list(vendor.hashtags)
    + ",\"details\":" + encode_details(vendor.details)
    + "}"
}

proc pretty_any(value: Any, level: Int, order: List[Str]) -> Result[Str, Error] {
  if value == null { return "null" }
  match value.require(Map[Any]) {
    Ok(map) => {
      let keys = if order.is_empty() { map.keys() } else { order }
      if keys.is_empty() { return "{}" }
      var out = "{\n"
      for index in range(keys.len()) {
        let key = keys[index]
        let child = map.get(key) ?? null
        let comma = if index + 1 < keys.len() { "," } else { "" }
        out += spaces((level + 1) * 2) + fsutil.json_string(key) + ": " + pretty_any(child, level + 1, [])? + comma + "\n"
      }
      out + spaces(level * 2) + "}"
    }
    Err(_) => {
      match value.require(List[Any]) {
        Ok(items) => {
          if items.is_empty() { return "[]" }
          var out = "[\n"
          for index in range(items.len()) {
            let comma = if index + 1 < items.len() { "," } else { "" }
            out += spaces((level + 1) * 2) + pretty_any(items[index], level + 1, [])? + comma + "\n"
          }
          out + spaces(level * 2) + "]"
        }
        Err(_) => {
          match value.require(Str) {
            Ok(text) => fsutil.json_string(text)
            Err(_) => {
              match value.require(Bool) {
                Ok(flag) => bool_text(flag)
                Err(_) => {
                  match value.require(Int) {
                    Ok(count) => f"{count}"
                    Err(_) => {
                      match value.require(Float) {
                        Ok(number) => f"{number}"
                        Err(_) => fail "Unsupported value in research state."
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

proc profile_query_text(query: CapturedQuery) -> Result[Str, Error] {
  var lines = [
    "  \"profileQuery\": {",
    "    \"docId\": " + fsutil.json_string(query.doc_id) + ",",
    "    \"friendly\": " + fsutil.json_string(query.friendly) + ",",
    "    \"variables\": " + pretty_any(query.variables, 2, query.variable_order)?,
    "  },",
  ]
  lines.join("\n")
}

## Encode the research state as JSON.stringify(state, null, 2) plus a newline.
export proc encode_state(state: ResearchState) -> Result[Str, Error] {
  var lines: List[Str] = ["{"]
  if state.queries.is_empty() {
    lines += ["  \"queries\": {},"]
  } else {
    lines += ["  \"queries\": {"]
    for index in range(state.queries.len()) {
      let entry = state.queries[index]
      let query = entry.state
      let comma = if index + 1 < state.queries.len() { "," } else { "" }
      lines += [
        "    " + fsutil.json_string(entry.query) + ": {",
        "      \"cursor\": " + null_text(query.cursor) + ",",
        "      \"pages\": " + f"{query.pages}" + ",",
        "      \"done\": " + bool_text(query.done),
        "    }" + comma,
      ]
    }
    lines += ["  },"]
  }
  if state.profile_query == null {
    lines += ["  \"profileQuery\": null,"]
  } else {
    lines += [profile_query_text(state.profile_query?)?]
  }
  lines += [
    "  \"posts\": " + f"{state.posts}" + ",",
    "  \"images\": " + f"{state.images}" + ",",
    "  \"skippedVideos\": " + f"{state.skipped_videos}" + ",",
    "  \"vendors\": " + f"{state.vendors}",
    "}",
  ]
  lines.join("\n") + "\n"
}

## Encode a parked job with its fields in reference order.
export proc encode_job_parked(job: Job) -> Str {
  var lines = [
    "{",
    "  \"state\": " + fsutil.json_string(job.state) + ",",
    "  \"reason\": " + fsutil.json_string(job.reason) + ",",
    "  \"message\": " + fsutil.json_string(job.message) + ",",
    "  \"operation\": " + fsutil.json_string(job.operation) + ",",
    "  \"posts\": " + f"{job.posts}" + ",",
    "  \"parkedAt\": " + fsutil.json_string(job.parked_at),
    "}",
  ]
  lines.join("\n") + "\n"
}

proc job_field_text(map: Map[Any], key: Str) -> Str? {
  let raw = map.get(key) ?? null
  match raw.require(Str) {
    Ok(value) => value
    Err(_) => null
  }
}

proc job_field_int(map: Map[Any], key: Str) -> Int? {
  let raw = map.get(key) ?? null
  match raw.require(Int) {
    Ok(value) => value
    Err(_) => match raw.require(Float) {
      Ok(value) => {
        let floored = value.floor() ?? -1
        if floored.float() == value { floored } else { null }
      }
      Err(_) => null
    }
  }
}

## Decode a current or legacy job object.
export proc decode_job(value: Any, path: Str) -> Result[Job, Error] {
  match value.require(Map[Any]) {
    Ok(map) => {
      let reason = job_field_text(map, "reason")
      let message = job_field_text(map, "message")
      let operation = job_field_text(map, "operation")
      let parked_at = job_field_text(map, "parkedAt")
      let posts = job_field_int(map, "posts")
      let state_text = job_field_text(map, "state")
      if reason == null or message == null or operation == null or parked_at == null or posts == null {
        return Err(error.failure("Unreadable job file at " + path + "."))
      }
      let state = state_text ?? "parked"
      if state not in ["parked", "running"] {
        return Err(error.failure("Unreadable job file at " + path + "."))
      }
      let legacy = !("state" in map)
      Job(state: state, reason: reason ?? "", message: message ?? "", operation: operation ?? "", posts: posts ?? 0, parked_at: parked_at ?? "", legacy: legacy)
    }
    Err(_) => Err(error.failure("Unreadable job file at " + path + "."))
  }
}

## Encode a job marked running in the reference's compact form.
export proc encode_job_running(job: Job) -> Str {
  const state_text = "\"state\":\"running\""
  let reason = "\"reason\":" + fsutil.json_string(job.reason)
  let message = "\"message\":" + fsutil.json_string(job.message)
  let operation = "\"operation\":" + fsutil.json_string(job.operation)
  let posts = "\"posts\":" + f"{job.posts}"
  let parked_at = "\"parkedAt\":" + fsutil.json_string(job.parked_at)
  if job.legacy {
    "{" + [reason, message, operation, posts, parked_at, state_text].join(",") + "}"
  } else {
    "{" + [state_text, reason, message, operation, posts, parked_at].join(",") + "}"
  }
}

proc need_map(value: Any, path: Str) -> Result[Map[Any], Error] {
  match value.require(Map[Any]) {
    Ok(found) => found
    Err(_) => Err(error.failure("Unreadable record in " + path + "."))
  }
}

proc need_field(map: Map[Any], key: Str, path: Str) -> Result[Any, Error] {
  if key not in map { return Err(error.failure("Unreadable record in " + path + ".")) }
  Ok(map.get(key) ?? null)
}

proc need_text(map: Map[Any], key: Str, path: Str) -> Result[Str, Error] {
  let raw = need_field(map, key, path)?
  match raw.require(Str) {
    Ok(found) => found
    Err(_) => Err(error.failure("Unreadable record in " + path + "."))
  }
}

proc need_nullable_text(map: Map[Any], key: Str, path: Str) -> Result[Str?, Error] {
  let raw = need_field(map, key, path)?
  if raw == null { return null }
  match raw.require(Str) {
    Ok(found) => found
    Err(_) => Err(error.failure("Unreadable record in " + path + "."))
  }
}

proc need_number(map: Map[Any], key: Str, path: Str) -> Result[Float, Error] {
  let raw = need_field(map, key, path)?
  match raw.require(Int) {
    Ok(found) => found.float()
    Err(_) => match raw.require(Float) {
      Ok(found) => found
      Err(_) => Err(error.failure("Unreadable record in " + path + "."))
    }
  }
}

proc need_int(map: Map[Any], key: Str, path: Str) -> Result[Int, Error] {
  let raw = need_field(map, key, path)?
  match raw.require(Int) {
    Ok(found) => found
    Err(_) => match raw.require(Float) {
      Ok(found) => {
        let floored = found.floor() ?? -1
        if floored.float() == found { floored } else { Err(error.failure("Unreadable record in " + path + ".")) }
      }
      Err(_) => Err(error.failure("Unreadable record in " + path + "."))
    }
  }
}

proc need_bool(map: Map[Any], key: Str, path: Str) -> Result[Bool, Error] {
  let raw = need_field(map, key, path)?
  match raw.require(Bool) {
    Ok(found) => found
    Err(_) => Err(error.failure("Unreadable record in " + path + "."))
  }
}

proc need_text_list(map: Map[Any], key: Str, path: Str) -> Result[List[Str], Error] {
  let raw = need_field(map, key, path)?
  match raw.require(List[Any]) {
    Ok(items) => {
      var out: List[Str] = []
      for item in items {
        match item.require(Str) {
          Ok(text) => out += [text]
          Err(_) => return Err(error.failure("Unreadable record in " + path + "."))
        }
      }
      out
    }
    Err(_) => Err(error.failure("Unreadable record in " + path + "."))
  }
}

proc decode_author(value: Any, path: Str) -> Result[Author, Error] {
  let map = need_map(value, path)?
  let id = need_text(map, "id", path)?
  let username = need_text(map, "username", path)?
  let full_name = need_nullable_text(map, "fullName", path)?
  let is_verified = need_bool(map, "isVerified", path)?
  Author(id: id, username: username, full_name: full_name, is_verified: is_verified)
}

proc decode_image_ref(value: Any, path: Str) -> Result[ImageRef, Error] {
  let map = need_map(value, path)?
  let url = need_text(map, "url", path)?
  let width = need_number(map, "width", path)?
  let height = need_number(map, "height", path)?
  ImageRef(url: url, width: width, height: height)
}

proc decode_post(value: Any, path: Str) -> Result[Post, Error] {
  let map = need_map(value, path)?
  let shortcode = need_text(map, "shortcode", path)?
  let media_id = need_nullable_text(map, "mediaId", path)?
  let author = decode_author(need_field(map, "author", path)?, path)?
  let caption = need_nullable_text(map, "caption", path)?
  let hashtags = need_text_list(map, "hashtags", path)?
  let mentions = need_text_list(map, "mentions", path)?
  let taken_raw = need_field(map, "takenAt", path)?
  var taken_at: Float? = null
  if taken_raw != null {
    match taken_raw.require(Int) {
      Ok(found) => { taken_at = found.float() }
      Err(_) => match taken_raw.require(Float) {
        Ok(found) => { taken_at = found }
        Err(_) => return Err(error.failure("Unreadable record in " + path + "."))
      }
    }
  }
  let like_count = need_number(map, "likeCount", path)?
  let comment_count = need_number(map, "commentCount", path)?
  let post_type = need_text(map, "postType", path)?
  if post_type not in ["photo", "carousel"] { return Err(error.failure("Unreadable record in " + path + ".")) }
  let images_raw = need_field(map, "images", path)?
  let images_result = images_raw.require(List[Any])
  if images_result is Err(_) { return Err(error.failure("Unreadable record in " + path + ".")) }
  var images: List[ImageRef] = []
  for item in images_result? { images += [decode_image_ref(item, path)?] }
  let source_query = need_text(map, "sourceQuery", path)?
  Post(shortcode: shortcode, media_id: media_id, author: author, caption: caption, hashtags: hashtags, mentions: mentions, taken_at: taken_at, like_count: like_count, comment_count: comment_count, post_type: post_type, images: images, source_query: source_query)
}

proc decode_details(value: Any, path: Str) -> Result[ProfileDetails, Error] {
  let map = need_map(value, path)?
  let id = need_text(map, "id", path)?
  let username = need_text(map, "username", path)?
  let full_name = need_nullable_text(map, "fullName", path)?
  let biography = need_nullable_text(map, "biography", path)?
  let external_url = need_nullable_text(map, "externalUrl", path)?
  let category = need_nullable_text(map, "category", path)?
  let is_business = need_bool(map, "isBusiness", path)?
  let is_verified = need_bool(map, "isVerified", path)?
  let follower_count = need_number(map, "followerCount", path)?
  let city = need_nullable_text(map, "city", path)?
  let address = need_nullable_text(map, "address", path)?
  ProfileDetails(id: id, username: username, full_name: full_name, biography: biography, external_url: external_url, category: category, is_business: is_business, is_verified: is_verified, follower_count: follower_count, city: city, address: address)
}

proc decode_vendor(value: Any, path: Str) -> Result[Vendor, Error] {
  let map = need_map(value, path)?
  let username = need_text(map, "username", path)?
  let id = need_text(map, "id", path)?
  let full_name = need_nullable_text(map, "fullName", path)?
  let score = need_number(map, "score", path)?
  let reasons = need_text_list(map, "reasons", path)?
  let post_count = need_int(map, "postCount", path)?
  let total_likes = need_number(map, "totalLikes", path)?
  let sample_captions = need_text_list(map, "sampleCaptions", path)?
  let booths = need_text_list(map, "booths", path)?
  let hashtags = need_text_list(map, "hashtags", path)?
  let details_raw = need_field(map, "details", path)?
  var details: ProfileDetails? = null
  if details_raw != null { details = decode_details(details_raw, path)? }
  Vendor(username: username, id: id, full_name: full_name, score: score, reasons: reasons, post_count: post_count, total_likes: total_likes, sample_captions: sample_captions, booths: booths, hashtags: hashtags, details: details)
}

proc jsonl_lines(path: Path) -> Result[List[Str], Error] {
  let raw = match fs.stat(path) {
    Ok(_) => path.read_text()?
    Err(e) => {
      if fsutil.not_found(e) { return [] }
      return Err(e)
    }
  }
  let parts = raw.split("\n")
  var lines: List[Str] = []
  for index in range(parts.len() - 1) {
    if trim_js(parts[index]) != "" { lines += [parts[index]] }
  }
  lines
}

## Load unique posts by shortcode, keeping the first order and last value.
export proc load_posts(store: ResearchStore) -> Result[List[Post], Error] {
  let lines = jsonl_lines(store.posts_path)?
  var order: List[Str] = []
  var by: Map[Post] = {}
  for line in lines {
    let decoded = json.decode(line)
    if decoded is Err(_) {
      return Err(error.failure("Unreadable JSONL record in " + store.posts_path.display() + "."))
    }
    let post = decode_post(decoded ?? null, store.posts_path.display())?
    if post.shortcode not in by { order += [post.shortcode] }
    by[post.shortcode] = post
  }
  var out: List[Post] = []
  for shortcode in order {
    guard let post = by.get(shortcode) else { continue }
    out += [post]
  }
  out
}

## Drop a last line that a killed run left unfinished, so the next record starts on its own line.
export proc drop_torn_post(store: ResearchStore) -> Result[Unit, Error] {
  let text = fsutil.read_text_or_null(store.posts_path)? ?? ""
  if text == "" or text.ends_with("\n") { return Ok(()) }
  let lines = text.split("\n")
  let whole = lines[..lines.len() - 1]
  fsutil.write_atomic_text(store.posts_path, if whole.is_empty() { "" } else { whole.join("\n") + "\n" }, mode: file_mode()?)
}

## Append a post record unless its shortcode is already known.
export proc append_post(store: ResearchStore, post: Post, known: Map[Bool]?) -> Result[Bool, Error] {
  if known != null {
    let seen = known?
    if post.shortcode in seen { return false }
  }
  let file = fs.open_file(store.posts_path, create: true)?
  let size = file.size()?
  file.write_at(size, encode_post(post) + "\n")?
  file.close()
  true
}

## Load vendor records in file order.
export proc load_vendors(store: ResearchStore) -> Result[List[Vendor], Error] {
  let lines = jsonl_lines(store.vendors_path)?
  var out: List[Vendor] = []
  for line in lines {
    let decoded = json.decode(line)
    if decoded is Err(_) {
      return Err(error.failure("Unreadable JSONL record in " + store.vendors_path.display() + "."))
    }
    out += [decode_vendor(decoded ?? null, store.vendors_path.display())?]
  }
  out
}

## Atomically replace vendors.jsonl with the ranked vendors.
export proc write_vendors(store: ResearchStore, vendors: List[Vendor]) -> Result[Unit, Error] {
  var lines: List[Str] = []
  for vendor in vendors { lines += [encode_vendor(vendor)] }
  let text = if lines.is_empty() { "" } else { lines.join("\n") + "\n" }
  fsutil.write_atomic_text(store.vendors_path, text, mode: file_mode()?)?
}

## The default empty research state.
export pure empty_state() -> ResearchState {
  ResearchState(queries: [], profile_query: null, posts: 0, images: 0, skipped_videos: 0, vendors: 0)
}

proc decode_state(value: Any, path: Str, query_order: List[Str], variable_order: List[Str]) -> Result[ResearchState, Error] {
  let map = need_map(value, path)?
  let queries_raw = need_field(map, "queries", path)?
  let queries_map = need_map(queries_raw, path)?
  let query_keys = if query_order.is_empty() { queries_map.keys() } else { query_order }
  var queries: List[QueryEntry] = []
  for query in query_keys {
    let raw = queries_map.get(query) ?? null
    let entry_map = need_map(raw, path)?
    let cursor = need_nullable_text(entry_map, "cursor", path)?
    let pages = need_int(entry_map, "pages", path)?
    let done = need_bool(entry_map, "done", path)?
    queries += [QueryEntry(query: query, state: QueryState(cursor: cursor, pages: pages, done: done))]
  }
  let profile_raw = need_field(map, "profileQuery", path)?
  var profile_query: CapturedQuery? = null
  if profile_raw != null {
    let profile_map = need_map(profile_raw, path)?
    let doc_id = need_text(profile_map, "docId", path)?
    let friendly = need_text(profile_map, "friendly", path)?
    let variables_raw = need_field(profile_map, "variables", path)?
    let variables = need_map(variables_raw, path)?
    let order = if variable_order.is_empty() { variables.keys() } else { variable_order }
    profile_query = CapturedQuery(doc_id: doc_id, friendly: friendly, variables: variables, variable_order: order)
  }
  let posts = need_int(map, "posts", path)?
  let images = need_int(map, "images", path)?
  let skipped_videos = need_int(map, "skippedVideos", path)?
  let vendors = need_int(map, "vendors", path)?
  ResearchState(queries: queries, profile_query: profile_query, posts: posts, images: images, skipped_videos: skipped_videos, vendors: vendors)
}

## Load state.json, or the empty state when it is absent.
export proc load_state(store: ResearchStore) -> Result[ResearchState, Error] {
  let raw = fsutil.read_text_or_null(store.state_path)?
  if raw == null { return empty_state() }
  let text = raw ?? ""
  let decoded = json.decode(text)
  if decoded is Err(_) {
    return Err(error.failure("Unreadable research state at " + store.state_path.display() + "."))
  }
  let value = decoded ?? null
  let query_order = match json.declared_keys(text, ["queries"]) {
    Ok(found) => found
    Err(_) => []
  }
  let variable_order = match json.declared_keys(text, ["profileQuery", "variables"]) {
    Ok(found) => found
    Err(_) => []
  }
  decode_state(value, store.state_path.display(), query_order, variable_order)
}

## Atomically replace state.json.
export proc save_state(store: ResearchStore, state: ResearchState) -> Result[Unit, Error] {
  fsutil.write_atomic_text(store.state_path, encode_state(state)?, mode: file_mode()?)?
}

## The media file path for one image index.
export pure image_path(store: ResearchStore, shortcode: Str, index: Int) -> Path {
  let name = if index == 0 { shortcode + ".jpg" } else { shortcode + "_" + f"{index + 1}" + ".jpg" }
  fp"{join_text(store.media_text, name)}"
}

## Whether a media file exists and has bytes.
export proc is_downloaded(path: Path) -> Bool {
  match fs.stat(path) {
    Ok(meta) => meta.size > 0
    Err(_) => false
  }
}

## Fetch one photo and store it atomically, classifying media failures.
export proc fetch_photo(url: Str, path: Path, max_bytes: Int, run_: control.Run) -> Result[PhotoFetch, Error] {
  match try {
    let data = browser.media_bytes(url, max_bytes, run_)?
    if data.len() == 0 { fail "empty response body" }
    fsutil.write_atomic_bytes(path, data, mode: file_mode()?)?
    PhotoFetch(status: "downloaded", message: "")
  } {
    Ok(found) => found
    Err(e) => {
      if e is failures.Failure.MediaTooLarge {..} {
        PhotoFetch(status: "skipped", message: "")
      } else if e is failures.Failure.Stopped {..} or e is failures.Failure.MediaUnavailable {..} or failures.failure_info(e) != null {
        return Err(e)
      } else {
        PhotoFetch(status: "failed", message: e.message)
      }
    }
  }
}

proc lock_owner_alive(owner: Int) -> Bool {
  if owner <= 0 { return false }
  match try { process.list()? |> collect()? } {
    Ok(entries) => {
      for entry in entries {
        if entry.pid == owner { return true }
      }
      false
    }
    Err(_) => false
  }
}

proc number_from_text(text: Str) -> Float? {
  let trimmed = trim_js(text)
  if trimmed == "" { return 0.0 }
  match trimmed.parse_float() {
    Ok(found) => {
      if found == found { found } else { null }
    }
    Err(_) => null
  }
}

## Create run.lock exclusively, recovering a stale lock from a dead run.
export proc acquire_lock(store: ResearchStore) -> Result[Unit, Error] {
  let pid = process.current_pid()?
  for _ in range(2) {
    match store.lock_path.write_new(f"{pid}") {
      Ok(_) => {
        let _ = fs.fsync(store.lock_path)
        return Ok(())
      }
      Err(e) => {
        if e.message.find("File exists") == null and e.message.find("EEXIST") == null {
          return Err(e)
        }
        let text = store.lock_path.read_text()?
        let owner = number_from_text(text)
        let alive = if owner == null { false } else {
          let value = owner ?? 0.0
          let floored = value.floor() ?? -1
          if floored.float() == value and floored > 0 { lock_owner_alive(floored) } else { false }
        }
        if alive {
          let value = owner ?? 0.0
          return Err(error.failure("Another oedo research run is active (pid " + f"{value.round() ?? 0}" + ")."))
        }
        fsutil.remove_if_exists(store.lock_path)?
      }
    }
  }
  Err(error.failure("Could not acquire the oedo research lock."))
}

## Remove run.lock if it exists.
export proc release_lock(store: ResearchStore) -> Result[Unit, Error] {
  fsutil.remove_if_exists(store.lock_path)
}

## Replace job.json with a parked marker.
export proc write_parked_job(store: ResearchStore, job: Job) -> Result[Unit, Error] {
  fsutil.write_atomic_text(store.job_path, encode_job_parked(job), mode: file_mode()?)?
}

## Mark a resumed job as running.
export proc write_running_job(store: ResearchStore, job: Job) -> Result[Unit, Error] {
  fsutil.write_atomic_text(store.job_path, encode_job_running(job), mode: file_mode()?)?
}

## Remove job.json if it exists.
export proc clear_job(store: ResearchStore) -> Result[Unit, Error] {
  fsutil.remove_if_exists(store.job_path)
}
