use parse
use store
use support

proc input_map(ctx: TestContext, name: Str) -> Result[Map[Any], Error] {
  let text = support.recorded(ctx, name)?
  let decoded = json.decode(text)?
  decoded.require(Map[Any])?
}

proc recorded_map(ctx: TestContext, name: Str) -> Result[Map[Any], Error] {
  let text = support.recorded(ctx, name)?
  let decoded = json.decode(text)?
  decoded.require(Map[Any])?
}

proc text_of(map: Map[Any], key: Str) -> Str {
  (map.get(key) ?? null).require(Str) ?? ""
}

test search_parser_matches_typescript { |ctx|
  let input = input_map(ctx, "search-page-input.json")?
  let data = json.get(input, ["data"], null).require(Map[Any])?
  let page = parse.parse_search_data(data, "oedo antique market")
  assert parse.encode_search_page(page) == support.recorded(ctx, "search-page-result.json")?
  let edges_input = input_map(ctx, "search-edges-input.json")?
  let edges_page = parse.parse_search_data(edges_input, "oedo antique market")
  assert parse.encode_search_page(edges_page) == support.recorded(ctx, "search-edges-result.json")?
  var lines: List[Str] = []
  for post in edges_page.posts { lines += [store.encode_post(post)] }
  let jsonl = if lines.is_empty() { "" } else { lines.join("\n") + "\n" }
  assert jsonl == support.recorded(ctx, "search-edges-posts.jsonl")?, jsonl
  assert edges_page.skipped_videos == 4 and edges_page.unrecognized == 5
  assert edges_page.cursor == "cursor-2" and edges_page.has_next
  let null_data: Map[Any] = {xdt_fbsearch__top_serp_graphql: null}
  let null_result = parse.parse_search_data(null_data, "no results")
  assert parse.encode_search_page(null_result) == support.recorded(ctx, "search-null-result.json")?
  let unexpected_data: Map[Any] = {unexpected: true}
  let unexpected = parse.parse_search_data(unexpected_data, "oedo antique market")
  assert parse.encode_search_page(unexpected) == support.recorded(ctx, "search-unexpected-result.json")?
  let page_info_map: Map[Any] = {edges: [], page_info: null}
  let bad_data: Map[Any] = {xdt_fbsearch__top_serp_graphql: page_info_map}
  let bad_page = parse.parse_search_data(bad_data, "bad page")
  assert parse.encode_search_page(bad_page) == support.recorded(ctx, "search-bad-pageinfo-result.json")?
}

test profile_parser_matches_typescript { |ctx|
  let basic = input_map(ctx, "profile-input.json")?
  let basic_data = json.get(basic, ["data"], null).require(Map[Any])?
  let detail = parse.parse_profile_data(basic_data)
  assert detail != null
  assert store.encode_details(detail) == support.recorded(ctx, "profile-result.json")?
  let edges = input_map(ctx, "profile-edges-input.json")?
  let edges_detail = parse.parse_profile_data(edges)
  assert store.encode_details(edges_detail) == support.recorded(ctx, "profile-edges-result.json")?
  let empty: Map[Any] = {}
  assert store.encode_details(parse.parse_profile_data(empty)) == support.recorded(ctx, "profile-missing-result.json")?
  let user_null: Map[Any] = {user: null}
  assert store.encode_details(parse.parse_profile_data(user_null)) == support.recorded(ctx, "profile-null-result.json")?
  assert parse.parse_profile_data(empty) == null
}

test hashtags_mentions_and_urls_match_typescript { |ctx|
  let expected = recorded_map(ctx, "hashtags.json")?
  let tags = parse.extract_hashtags("Oedo #骨董市 #antique_1 #antique_1 @dealer @shop_b\n#a-b")
  assert json.encode(tags)? == json.encode(json.get(expected, ["tags"], null))?
  let mentions = parse.extract_mentions("@dealer @shop_b @dealer! @a.b")
  assert json.encode(mentions)? == json.encode(json.get(expected, ["mentions"], null))?
  assert json.encode(parse.extract_hashtags(null))? == json.encode(json.get(expected, ["none"], null))?
  let urls = recorded_map(ctx, "urls.json")?
  env ({INSTAGRAM_ARCHIVE_ORIGIN: "https://www.instagram.com"}) {
    assert parse.search_url("oedo antique market") == text_of(urls, "search")
    assert parse.search_url("#大江戸骨董市") == text_of(urls, "searchHashtag")
    assert parse.search_url("骨董 & 市 🎌") == text_of(urls, "searchEmoji")
    assert parse.profile_url("masashi.inoue.311") == text_of(urls, "profile")
    assert parse.profile_url("古道具 吉川") == text_of(urls, "profileUnicode")
  }
}
