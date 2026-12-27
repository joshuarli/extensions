use fsutil
use store
use support
use vendors

proc posts_from_recorded(ctx: TestContext, name: Str) -> Result[List[store.Post], Error] {
  let text = support.recorded(ctx, name)?
  let decoded = json.decode(text)?
  let items = decoded.require(List[Any])?
  let dir = test.temp_dir(ctx)?
  var lines: List[Str] = []
  for item in items { lines += [json.encode(item)?] }
  let store_ = store.research_store(dir.display(), "photos")?
  fsutil.write_atomic_text(store_.posts_path, lines.join("\n") + "\n")?
  store.load_posts(store_)
}

proc encode_vendor_list(items: List[store.Vendor]) -> Str {
  var parts: List[Str] = []
  for item in items { parts += [store.encode_vendor(item)] }
  "[" + parts.join(",") + "]"
}

proc encode_evidence(evidence: vendors.VendorEvidence) -> Str {
  var reasons: List[Str] = []
  for value in evidence.reasons { reasons += [fsutil.json_string(value)] }
  var booths: List[Str] = []
  for value in evidence.booths { booths += [fsutil.json_string(value)] }
  var hashtags: List[Str] = []
  for value in evidence.hashtags { hashtags += [fsutil.json_string(value)] }
  var captions: List[Str] = []
  for value in evidence.sample_captions { captions += [fsutil.json_string(value)] }
  "{\"postCount\":" + f"{evidence.post_count}"
    + ",\"totalLikes\":" + f"{evidence.total_likes}"
    + ",\"reasons\":[" + reasons.join(",") + "]"
    + ",\"booths\":[" + booths.join(",") + "]"
    + ",\"hashtags\":[" + hashtags.join(",") + "]"
    + ",\"sampleCaptions\":[" + captions.join(",") + "]}"
}

proc recorded_details(ctx: TestContext) -> Result[store.ProfileDetails, Error] {
  let text = support.recorded(ctx, "vendor-details-b.json")?
  let decoded = json.decode(text)?
  let map = decoded.require(Map[Any])?
  let id = (map.get("id") ?? null).require(Str)?
  let username = (map.get("username") ?? null).require(Str)?
  let full_name_raw = map.get("fullName") ?? null
  var full_name: Str? = null
  if full_name_raw != null { full_name = full_name_raw.require(Str)? }
  let biography_raw = map.get("biography") ?? null
  var biography: Str? = null
  if biography_raw != null { biography = biography_raw.require(Str)? }
  let external_raw = map.get("externalUrl") ?? null
  var external_url: Str? = null
  if external_raw != null { external_url = external_raw.require(Str)? }
  let category_raw = map.get("category") ?? null
  var category: Str? = null
  if category_raw != null { category = category_raw.require(Str)? }
  let is_business = (map.get("isBusiness") ?? null).require(Bool)?
  let is_verified = (map.get("isVerified") ?? null).require(Bool)?
  let follower_raw = map.get("followerCount") ?? null
  let follower_count = match follower_raw.require(Int) {
    Ok(found) => found.float()
    Err(_) => follower_raw.require(Float)?
  }
  let city_raw = map.get("city") ?? null
  var city: Str? = null
  if city_raw != null { city = city_raw.require(Str)? }
  let address_raw = map.get("address") ?? null
  var address: Str? = null
  if address_raw != null { address = address_raw.require(Str)? }
  store.ProfileDetails(id: id, username: username, full_name: full_name, biography: biography, external_url: external_url, category: category, is_business: is_business, is_verified: is_verified, follower_count: follower_count, city: city, address: address)
}

test vendor_ranking_matches_typescript { |ctx|
  let posts = posts_from_recorded(ctx, "vendor-posts.json")?
  assert encode_evidence(vendors.collect_evidence(posts, "shop_a")) == support.recorded(ctx, "vendor-evidence-shop_a.json")?
  let ranked5 = vendors.rank_vendors(posts, 5)
  assert encode_vendor_list(ranked5) == support.recorded(ctx, "vendor-rank-5.json")?
  let ranked2 = vendors.rank_vendors(posts, 2)
  assert encode_vendor_list(ranked2) == support.recorded(ctx, "vendor-rank-2.json")?
  let candidates = vendors.mention_candidates(posts, 2)
  var candidate_parts: List[Str] = []
  for candidate in candidates {
    var caption_parts: List[Str] = []
    for caption in candidate.captions { caption_parts += [fsutil.json_string(caption)] }
    candidate_parts += ["{\"username\":" + fsutil.json_string(candidate.username) + ",\"count\":" + f"{candidate.count}" + ",\"captions\":[" + caption_parts.join(",") + "]}"]
  }
  assert "[" + candidate_parts.join(",") + "]" == support.recorded(ctx, "vendor-candidates.json")?
  assert store.encode_vendor(vendors.mention_vendor(candidates[0])) == support.recorded(ctx, "vendor-mention-vendor.json")?
  var all_candidates: List[Str] = []
  for candidate in vendors.mention_candidates(posts, 1) {
    var caption_parts: List[Str] = []
    for caption in candidate.captions { caption_parts += [fsutil.json_string(caption)] }
    all_candidates += ["{\"username\":" + fsutil.json_string(candidate.username) + ",\"count\":" + f"{candidate.count}" + ",\"captions\":[" + caption_parts.join(",") + "]}"]
  }
  assert "[" + all_candidates.join(",") + "]" == support.recorded(ctx, "vendor-candidates-1.json")?
  var before: store.Vendor? = null
  for vendor in ranked5 {
    if vendor.username == "shop_b" { before = vendor }
  }
  if before == null { fail "missing shop_b" }
  let before_vendor = before?
  let details = recorded_details(ctx)?
  assert store.encode_vendor(vendors.with_details(before_vendor, details, posts)) == support.recorded(ctx, "vendor-with-details.json")?
}
