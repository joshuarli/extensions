use browser
use failures
use fsutil
use model

type SavedCase = {url: Str, text: Str, found: Int}

proc home(ctx: TestContext) -> Result[Path, Error] {
  path.absolute(ctx.file)?.parent().parent()
}

proc fixture(ctx: TestContext, name: Str) -> Result[Any, Error] {
  json.read(home(ctx)? / "tests/fixtures" / name)?
}

proc node_json(ctx: TestContext, script: Str) -> Result[Str, Error] {
  let compiled = script.replace("__REPO__", with: (home(ctx)? .parent()).display())
  let result = process.capture(process.command_argv("node", ["node", "--input-type=module", "-e", compiled], timeout: 30s))?
  assert result.status.ok, result.stderr.decode_lossy()
  result.stdout.decode_lossy().trim()
}

const DASH = """<?xml version="1.0"?>
<MPD>
  <AdaptationSet contentType="video">
    <Representation id="1" bandwidth="1000" width="720" height="1280" codecs="avc1.4d401f">
      <BaseURL>https://cdn/video-720.mp4</BaseURL>
    </Representation>
    <Representation id="2" bandwidth="4000" width="1080" height="1920" codecs="avc1.640028">
      <BaseURL>https://cdn/video-1080.mp4</BaseURL>
    </Representation>
  </AdaptationSet>
  <AdaptationSet contentType="audio">
    <Representation id="3" bandwidth="64000" codecs="mp4a.40.2">
      <BaseURL>https://cdn/audio.mp4</BaseURL>
    </Representation>
  </AdaptationSet>
</MPD>"""

test timeline_parser_matches_typescript { |ctx|
  let raw = fixture(ctx, "timeline-profile.json")?
  let xsh_records = model.parse_timeline_page(model.array(raw), null)?
  let encoded = json.encode(xsh_records)?
  let script = """
import fs from "node:fs";
import { parseTimelinePage } from "__REPO__/instagram-archive-core/src/parser.ts";
const canon = v => Array.isArray(v) ? v.map(canon) : (v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
const raw = JSON.parse(fs.readFileSync("__FIXTURE__", "utf8"));
process.stdout.write(JSON.stringify(canon(parseTimelinePage(raw, null))));
"""
  let node_text = node_json(ctx, script.replace("__FIXTURE__", with: (home(ctx)? / "tests/fixtures/timeline-profile.json").display()))?
  assert encoded == node_text, encoded
  assert model.media_paths(xsh_records[0]) == ["img1.jpg"]
  assert model.media_jobs(xsh_records[1])[1]["path"] == "car1_2.mp4"
  assert model.is_post_complete(xsh_records[0], {"img1.jpg": true})
  assert !model.is_post_complete(xsh_records[1], {"car1_1.jpg": true})
  assert !model.is_post_complete({shortcode: "x", media: []}, {})
}

test tagged_parser_matches_typescript { |ctx|
  let raw = fixture(ctx, "tagged-page.json")?
  let xsh_records = model.parse_tagged_page(model.array(raw), null)?
  let encoded = json.encode(xsh_records)?
  let script = """
import fs from "node:fs";
import { parseTaggedPage } from "__REPO__/instagram-archive-core/src/parser.ts";
const canon = v => Array.isArray(v) ? v.map(canon) : (v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
const raw = JSON.parse(fs.readFileSync("__FIXTURE__", "utf8"));
process.stdout.write(JSON.stringify(canon(parseTaggedPage(raw, null))));
"""
  let node_text = node_json(ctx, script.replace("__FIXTURE__", with: (home(ctx)? / "tests/fixtures/tagged-page.json").display()))?
  assert encoded == node_text, encoded
  assert xsh_records[0]["postType"] == "video"
  assert model.media_list(xsh_records[0]).is_empty()
}

test parser_refuses_missing_media_and_unrecognized_nodes {
  match try { model.parse_timeline_node({code: "bad", image_versions2: {candidates: []}})? } {
    Err(e) => assert "had no usable media" in e.message, e.message
    Ok(_) => fail "expected parse failure"
  }
  match try { model.parse_timeline_node({code: "bad//x", image_versions2: {candidates: []}})? } {
    Err(e) => assert "Unrecognized shortcode" in e.message, e.message
    Ok(_) => fail "expected shortcode failure"
  }
  match try { model.parse_timeline_page([{code: "ok", media_type: 2, video_versions: [{url: "https://cdn/v.mp4", width: 1, height: 1}]}, null], null)? } {
    Err(e) => assert "unrecognized node" in e.message, e.message
    Ok(_) => fail "expected node failure"
  }
}

test post_media_matches_typescript_and_handles_nulls { |ctx|
  let scripts_any = model.array(fixture(ctx, "post-scripts.json")?)
  let scripts = [model.as_text(item) ?? "" for item in scripts_any]
  let script = """
import fs from "node:fs";
import { parsePostMedia } from "__REPO__/instagram-client-core/src/post-media.ts";
const canon = v => Array.isArray(v) ? v.map(canon) : (v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
const scripts = JSON.parse(fs.readFileSync("__FIXTURE__", "utf8"));
process.stdout.write(JSON.stringify(canon(parsePostMedia(scripts, "abc"))));
"""
  let node_text = node_json(ctx, script.replace("__FIXTURE__", with: (home(ctx)? / "tests/fixtures/post-scripts.json").display()))?
  assert json.encode(model.parse_post_media(scripts, "abc"))? == node_text
  let nulls = model.parse_post_media(scripts, "nulls")
  assert nulls.len() == 1 and model.as_text(json.get(nulls[0], ["url"], null)) == "https://cdn/cover.jpg"
  assert model.parse_post_media(scripts, "missing").is_empty()
  assert model.parse_post_media(["not json"], "abc").is_empty()
}

test collection_state_round_trip_and_malformed { |ctx|
  let state = model.decode_collection(fsutil.read_text_or_null(home(ctx)? / "tests/fixtures/legacy-state.json")? ?? "")
  assert state != null
  assert model.as_text(json.get(state?, ["cursor"], null)) == "next-page"
  let blank = model.empty_collection("profile", "blank")
  let restored = model.decode_collection(model.encode_collection(state?))
  assert json.encode(restored ?? blank)? == json.encode(state?)? 
  assert model.decode_collection("not json") == null
  assert model.decode_collection("{\"format\":\"wrong\"}") == null
  let empty = model.empty_collection("tagged", "alice-tagged")
  let decoded_empty = model.decode_collection(model.encode_collection(empty))
  assert model.as_text(json.get(decoded_empty ?? blank, ["kind"], null)) == "tagged"
}

test shortcodes_and_dash_tracks_match_typescript {
  let manifest = DASH
  let script = """
import { parseDashTracks, shortcodeToMediaId } from "__REPO__/instagram-client-core/src/hq.ts";
const canon = v => Array.isArray(v) ? v.map(canon) : (v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
const manifest = process.env.IG_MANIFEST || "";
process.stdout.write(JSON.stringify(canon({
  abc: shortcodeToMediaId("ABC"),
  long: shortcodeToMediaId("BZ9xQ3KlmNo"),
  tracks: parseDashTracks(manifest),
})));
"""
  let compiled = script.replace("__REPO__", with: (home_global()? .parent()).display())
  let result = process.capture(process.command_argv("node", ["node", "--input-type=module", "-e", compiled], env: {IG_MANIFEST: manifest}, timeout: 30s))?
  assert result.status.ok, result.stderr.decode_lossy()
  let node_value = json.decode(result.stdout.decode_lossy())?
  assert model.shortcode_to_media_id("ABC")? == model.as_text(json.get(node_value, ["abc"], null))
  assert model.shortcode_to_media_id("BZ9xQ3KlmNo")? == model.as_text(json.get(node_value, ["long"], null))
  let tracks = model.parse_dash_tracks(manifest)
  assert tracks != null
  assert model.as_text(json.get(tracks?, ["videoUrl"], null)) == "https://cdn/video-1080.mp4"
  assert model.as_text(json.get(tracks?, ["audioUrl"], null)) == "https://cdn/audio.mp4"
  assert model.parse_dash_tracks(rx"mp4a\.40\.2".replace(manifest, with: "avc1")) == null
  assert model.shortcode_to_media_id("") is Err(_)
  assert model.shortcode_to_media_id("bad!") is Err(_)
}

proc home_global() -> Result[Path, Error] {
  path.absolute(p"instagram")?.parent()
}

test retry_after_parsing_and_page_classification { |ctx|
  assert browser.retry_after_seconds("12")? == 12.0
  assert browser.retry_after_seconds("")? == 60.0
  assert browser.retry_after_seconds(null)? == 60.0
  assert browser.retry_after_seconds("-5")? == 0.0
  assert browser.retry_after_seconds("garbage")? == 60.0
  assert browser.retry_after_seconds("Wed, 21 Oct 2015 07:28:00 GMT")? == 0.0
  assert browser.classify_page("https://www.instagram.com/alice/", "normal text", "profile.posts")? == "ok"
  match try { browser.classify_page("https://www.instagram.com/", "Please verify your account", "profile.posts")? } {
    Err(failures.Failure.Checkpoint {message, operation}) => {
      assert message == "Instagram presented a security checkpoint." and operation == "profile.posts"
    }
    else => fail "expected checkpoint"
  }
  match try { browser.classify_page("https://www.instagram.com/", "Your account is temporarily blocked", "profile.posts")? } {
    Err(failures.Failure.Warning {..}) => ()
    else => fail "expected warning"
  }
  match try { browser.classify_page("https://www.instagram.com/accounts/login/", "", "profile.posts")? } {
    Err(failures.Failure.Auth {..}) => ()
    else => fail "expected auth"
  }
  assert browser.classify_page("https://www.instagram.com/alice/", "Sorry, this page isn't available.", "profile.posts")? == "unrecognized"
}

test saved_page_guard_accepts_only_saved_tab {
  assert browser.assert_saved_page("https://www.instagram.com/alice/saved/all-posts/", "", 3) is Ok(_)
  assert browser.assert_saved_page("https://www.instagram.com/alice/saved/all-posts/", "Saved\nOnly you can see", 0) is Ok(_)
  let cases: List[SavedCase] = [
    SavedCase(url: "https://www.instagram.com/alice/", text: "Saved", found: 12),
    SavedCase(url: "https://www.instagram.com/alice/", text: "Saved", found: 0),
    SavedCase(url: "https://www.instagram.com/alice/saved/all-posts/", text: "Sorry, this page isn't available.", found: 0),
  ]
  for item in cases {
    match try { browser.assert_saved_page(item.url, item.text, item.found)? } {
      Err(failures.Failure.Unrecognized {..}) => ()
      else => fail item.url
    }
  }
}

test uri_and_json_helpers_match_javascript { |ctx|
  let script = """
const canon = v => Array.isArray(v) ? v.map(canon) : (v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
process.stdout.write(JSON.stringify(canon({
  uri: encodeURIComponent("assets/my media & more/é?"),
  json: JSON.stringify("a\\"b\\\\c\\n\\t\\u000b<&>"),
  html: "a&b<c>\\"d\\"e'f".replace(/[&<>"']/gu, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"})[c]),
})));
"""
  let result = process.capture(process.command_argv("node", ["node", "-e", script], timeout: 30s))?
  assert result.status.ok, result.stderr.decode_lossy()
  let expected = json.decode(result.stdout.decode_lossy())?
  assert fsutil.encode_uri_component("assets/my media & more/é?") == model.as_text(json.get(expected, ["uri"], null))
  assert fsutil.json_string("a\"b\\c\n\t\u{000b}<&>") == model.as_text(json.get(expected, ["json"], null))
  assert fsutil.escape_html("a&b<c>\"d\"e'f") == model.as_text(json.get(expected, ["html"], null))
}
