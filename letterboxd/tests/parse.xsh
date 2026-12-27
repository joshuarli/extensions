use html
use model
use parse

const CAPTURED_AT = "2026-01-01T00:00:00.000Z"
const TS_SCRIPT = r"""
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const repo = process.env.REPO;
const fixtures = process.env.FIXTURES;
const parse = await import(pathToFileURL(repo + "/letterboxd-client-core/src/parse.ts").href);
const f = (n) => readFileSync(fixtures + "/" + n, "utf8");
const CAPTURED_AT = "2026-01-01T00:00:00.000Z";
const out = { films: {} };
for (const slug of ["companion-2025", "missing-you-2025", "ne-zha-2"]) {
  out.films[slug] = parse.parseFilmPage({
    html: f(slug + ".html"), jsonText: f(slug + ".json"),
    statsHtml: f(slug + ".stats.html"), histogramHtml: f(slug + ".histogram.html"),
    capturedAt: CAPTURED_AT,
  });
}
out.emptyHistogram = parse.parseFilmPage({
  html: f("companion-2025.html"), jsonText: f("companion-2025.json"),
  statsHtml: f("companion-2025.stats.html"), histogramHtml: f("melissa-villasenor-welpwhat-now.histogram.html"),
  capturedAt: CAPTURED_AT,
}).film.ratings.distribution;
out.noBody = parse.parseFilmPage({
  html: f("companion-2025.html").replaceAll("js-review-body", "js-removed-body"),
  jsonText: f("companion-2025.json"), statsHtml: f("companion-2025.stats.html"),
  histogramHtml: f("companion-2025.histogram.html"), capturedAt: CAPTURED_AT,
}).film;
out.fullReview = parse.parseFullReviewText(f("ne-zha-2-review-810476685-full.html"));
out.index = parse.parseReleaseIndexPage(f("release-index-2025-page-1.html"));
process.stdout.write(JSON.stringify(out));
"""

proc home_of(ctx: TestContext) -> Result[Path, Error] { path.absolute(ctx.file)?.parent().parent() }
proc fixtures_of(ctx: TestContext) -> Result[Path, Error] { (home_of(ctx)?).parent() / "letterboxd-client-core/test/fixtures" }

proc typescript_fixtures(ctx: TestContext) -> Result[Any, Error] {
  let repo = (home_of(ctx)?).parent()
  let fixtures = fixtures_of(ctx)?
  var environment: Map[Bytes] = {}
  environment = environment.set("REPO", bytes.from_text(repo.display()))
  environment = environment.set("FIXTURES", bytes.from_text(fixtures.display()))
  let got = process.capture(process.command_argv("node", ["node", "--input-type=module", "-e", TS_SCRIPT], env: environment))?
  assert got.status.ok, got.stderr.decode_lossy()
  json.decode(got.stdout.decode_lossy())
}

proc xsh_film(fixtures: Path, slug: Str) -> Result[model.ParsedFilmPage, Error] {
  parse.parse_film_page(model.FilmPageInput(
    html: (fixtures / f"{slug}.html").read_text()?,
    jsonText: (fixtures / f"{slug}.json").read_text()?,
    statsHtml: (fixtures / f"{slug}.stats.html").read_text()?,
    histogramHtml: (fixtures / f"{slug}.histogram.html").read_text()?,
    capturedAt: CAPTURED_AT,
  ))
}

proc same(value: Any, expected: Any, label: Str) -> Result[Unit, Error] {
  let actual_text = json.encode(value)?
  let expected_text = json.encode(expected)?
  assert actual_text == expected_text, label
  Ok(())
}

test differential_fixture_parsers_match_the_typescript_parser { |ctx|
  let fixtures = fixtures_of(ctx)?
  let expected = typescript_fixtures(ctx)?
  for slug in ["companion-2025", "missing-you-2025", "ne-zha-2"] {
    let got = xsh_film(fixtures, slug)?
    same(got, json.get(expected, ["films", slug], null), slug)?
  }
  let empty_histogram = parse.parse_film_page(model.FilmPageInput(
    html: (fixtures / "companion-2025.html").read_text()?,
    jsonText: (fixtures / "companion-2025.json").read_text()?,
    statsHtml: (fixtures / "companion-2025.stats.html").read_text()?,
    histogramHtml: (fixtures / "melissa-villasenor-welpwhat-now.histogram.html").read_text()?,
    capturedAt: CAPTURED_AT,
  ))?
  same(empty_histogram.film.ratings?.distribution ?? [], json.get(expected, ["emptyHistogram"], null), "empty histogram")?
  let no_body_html = (fixtures / "companion-2025.html").read_text()?.replace("js-review-body", with: "js-removed-body")
  let no_body = parse.parse_film_page(model.FilmPageInput(
    html: no_body_html,
    jsonText: (fixtures / "companion-2025.json").read_text()?,
    statsHtml: (fixtures / "companion-2025.stats.html").read_text()?,
    histogramHtml: (fixtures / "companion-2025.histogram.html").read_text()?,
    capturedAt: CAPTURED_AT,
  ))?
  same(no_body.film, json.get(expected, ["noBody"], null), "no body")?
  let full = parse.parse_full_review_text((fixtures / "ne-zha-2-review-810476685-full.html").read_text()?)?
  same(full, json.get(expected, ["fullReview"], null), "full review")?
  let index = parse.parse_release_index_page((fixtures / "release-index-2025-page-1.html").read_text()?)?
  same(index, json.get(expected, ["index"], null), "release index")?
}

test empty_histogram_buckets_count_as_zero_ratings { |ctx|
  let fixtures = fixtures_of(ctx)?
  let parsed = parse.parse_film_page(model.FilmPageInput(
    html: (fixtures / "companion-2025.html").read_text()?,
    jsonText: (fixtures / "companion-2025.json").read_text()?,
    statsHtml: (fixtures / "companion-2025.stats.html").read_text()?,
    histogramHtml: (fixtures / "melissa-villasenor-welpwhat-now.histogram.html").read_text()?,
    capturedAt: CAPTURED_AT,
  ))?
  assert (parsed.film.ratings?.distribution ?? []) == [1, 0, 7, 13, 23, 62, 41, 36, 8, 11]
}

test earliest_release_uses_grouped_release_tables_not_first_row { |ctx|
  let fixtures = fixtures_of(ctx)?
  let parsed = xsh_film(fixtures, "companion-2025")?
  let first = parsed.film.releases[0]
  assert first.date == "2025-01-25" and first.type == "Premiere"
  assert first.countries[0].name == "Germany" and first.countries[0].note == "Fantasy Filmfest White Nights"
  assert parsed.film.releases |> any { .date == "2025-01-22" and .type == "Theatrical limited" }
  assert parsed.film.releaseDate == "2025-01-22"
  assert parsed.film.ids == {letterboxd: 977172, slug: "companion-2025", imdb: "tt26584495", tmdb: 1084199, tmdbType: "movie"}
  assert parsed.film.title == "Companion" and parsed.film.runtimeMinutes == 97
  assert parsed.film.countries == ["USA"] and parsed.film.primaryLanguage == "English"
  assert parsed.film.genres == ["Thriller", "Science Fiction", "Horror"]
  assert parsed.film.alternativeTitles[0] == "Compañera Perfecta"
  assert parsed.film.popularReviews.len() == 12
  assert parsed.film.statistics == model.Statistics(watched: 2004709, listed: 283959, liked: 551721)
}

test tmdb_tv_identifiers_come_from_external_link { |ctx|
  let fixtures = fixtures_of(ctx)?
  let parsed = xsh_film(fixtures, "missing-you-2025")?
  assert parsed.film.ids.tmdb == 244243 and parsed.film.ids.tmdbType == "tv"
  assert parsed.film.ids.imdb == "tt31019484"
  assert parsed.film.releaseDate == "2025-01-01"
  assert parsed.film.runtimeMinutes == null
  assert parsed.truncatedReviews.is_empty()
}

test original_titles_and_truncated_reviews_are_detected { |ctx|
  let fixtures = fixtures_of(ctx)?
  let parsed = xsh_film(fixtures, "ne-zha-2")?
  assert parsed.film.originalTitle == "哪吒之魔童闹海"
  assert parsed.film.primaryLanguage == "Chinese"
  assert parsed.film.releaseDate == "2025-01-29"
  assert parsed.truncatedReviews == [model.TruncatedReview(viewingId: "810476685", fullTextUrl: "/s/full-text/viewing:810476685/")]
}

test popular_review_without_body_is_empty { |ctx|
  let fixtures = fixtures_of(ctx)?
  let markup = (fixtures / "companion-2025.html").read_text()?.replace("js-review-body", with: "js-removed-body")
  let parsed = parse_film_page_custom(fixtures, markup)?
  assert parsed.film.popularReviews.len() == 12
  assert parsed.film.popularReviews[0].bodyHtml == ""
  assert parsed.film.popularReviews[0].language == null
  assert parsed.film.popularReviews[1].bodyHtml == ""
  assert parsed.film.popularReviews[1].language == null
}

proc parse_film_page_custom(fixtures: Path, markup: Str) -> Result[model.ParsedFilmPage, Error] {
  parse.parse_film_page(model.FilmPageInput(
    html: markup,
    jsonText: (fixtures / "companion-2025.json").read_text()?,
    statsHtml: (fixtures / "companion-2025.stats.html").read_text()?,
    histogramHtml: (fixtures / "companion-2025.histogram.html").read_text()?,
    capturedAt: CAPTURED_AT,
  ))
}

test full_review_text_extracts_prose_and_keeps_html { |ctx|
  let fixtures = fixtures_of(ctx)?
  let full = parse.parse_full_review_text((fixtures / "ne-zha-2-review-810476685-full.html").read_text()?)?
  assert full.bodyHtml.byte_len() > 1000
  assert "a pedestal as well" in full.bodyHtml
  assert "{2025 Movies Ranked}" in full.bodyHtml
  assert "<p>This will easily go down" in full.bodyHtml
  assert "<br>" in full.bodyHtml
  let empty = match parse.parse_full_review_text("   ") {
    Ok(_) => { fail "expected empty full review" }
    Err(error) => error.message
  }
  assert empty == "Letterboxd full review text was empty.", empty
}

test release_index_page_extracts_72_entries_and_next { |ctx|
  let fixtures = fixtures_of(ctx)?
  let page = parse.parse_release_index_page((fixtures / "release-index-2025-page-1.html").read_text()?)?
  assert page.entries.len() == 72 and page.hasNext
  assert page.entries[0] == model.ReleaseIndexEntry(href: "https://letterboxd.com/film/dont-die-the-man-who-wants-to-live-forever/", position: 1)
  assert page.entries[71].href == "https://letterboxd.com/film/la-latina/"
}

test release_index_rejects_truncated_nonfinal_page {
  let page = model.ReleaseIndexPage(entries: [model.ReleaseIndexEntry(href: "https://letterboxd.com/film/example/", position: 1)], hasNext: true)
  let message = match parse.assert_complete_release_index_page(page, 7) {
    Ok(_) => { fail "expected truncated index rejection" }
    Err(error) => error.message
  }
  assert "instead of 72" in message, message
  let empty = model.ReleaseIndexPage(entries: [], hasNext: false)
  assert "returned no films" in (match parse.assert_complete_release_index_page(empty, 3) {
    Ok(_) => { fail "expected empty index rejection" }
    Err(error) => error.message
  })
}

proc parse_with_histogram_and_payload(fixtures: Path, markup: Str, json_text: Str, histogram: Str?) -> Result[model.ParsedFilmPage, Error] {
  parse.parse_film_page(model.FilmPageInput(
    html: markup,
    jsonText: json_text,
    statsHtml: (fixtures / "companion-2025.stats.html").read_text()?,
    histogramHtml: histogram,
    capturedAt: CAPTURED_AT,
  ))
}

test film_page_errors_name_missing_canonical_title_and_id { |ctx|
  let fixtures = fixtures_of(ctx)?
  let no_canonical = parse_with_histogram_and_payload(fixtures, "<html><head></head><body></body></html>", "{}", null)
  assert "no valid canonical film URL" in (match no_canonical {
    Ok(_) => { fail "expected missing canonical error" }
    Err(error) => error.message
  })
  let linked = "<html><head><link rel=\"canonical\" href=\"https://letterboxd.com/film/test-2025/\"></head><body></body></html>"
  let no_title = parse_with_histogram_and_payload(fixtures, linked, "{\"id\":42}", null)
  assert "Letterboxd film page has no movie title: https://letterboxd.com/film/test-2025/" == (match no_title {
    Ok(_) => { fail "expected missing title error" }
    Err(error) => error.message
  })
  let no_id = parse_with_histogram_and_payload(fixtures, linked, "{\"name\":\"Test\"}", null)
  assert "Letterboxd film page has no numeric film id: https://letterboxd.com/film/test-2025/" == (match no_id {
    Ok(_) => { fail "expected missing id error" }
    Err(error) => error.message
  })
}

test parser_handles_entities_quotes_void_tags_and_implied_closes {
  let document = html.parse_document("<div id=\"a\" class=\"x  y\"><p>one&nbsp;two<p>three<br/>four<img src=\"i\"><span>L&#039;acompanante &amp; co</span></div>")
  if let div = html.find_by_id(document, "a") {
    assert html.has_classes(div, ["x", "y"])
    let paragraphs = html.find_all_tag(div, "p")
    assert paragraphs.len() == 2
    assert html.element_text(paragraphs[0]) == "one two"
    assert html.element_text(paragraphs[1]) == "threefourL'acompanante & co"
    assert html.node_attr(html.find_tag(div, "img"), "src") == "i"
    let serialized = html.inner_html(paragraphs[1])
    assert serialized == "three<br>four<img src=\"i\"><span>L'acompanante &amp; co</span>", serialized
  }
  let nbsp_document = html.parse_document("<p>a&nbsp;b</p>")
  if let paragraph = html.find_tag(nbsp_document, "p") {
    assert html.inner_html(paragraph) == "a&#160;b"
  }
  let raw_document = html.parse_document("<script>var x = \"<p>not a tag</p>\";</script><p>ok</p>")
  assert html.find_all_tag(raw_document, "p").len() == 1
}

test histogram_and_json_payload_errors_are_reported { |ctx|
  let fixtures = fixtures_of(ctx)?
  let histogram = "<html><body><div class=\"rating-histogram\"><a class=\"barcolumn\" title=\"1 rating\"></a><a class=\"barcolumn\" title=\"2 ratings\"></a></div></body></html>"
  let message = match parse_film_page_with_histogram(fixtures, histogram) {
    Ok(_) => { fail "expected histogram bucket count error" }
    Err(error) => error.message
  }
  assert message == "Letterboxd returned 2 rating histogram buckets instead of 10.", message
  let unreadable = "<html><body><div class=\"rating-histogram\"><a class=\"barcolumn\" title=\"many\"></a></div></body></html>"
  assert "unreadable rating histogram count" in (match parse_film_page_with_histogram(fixtures, unreadable) {
    Ok(_) => { fail "expected unreadable histogram count" }
    Err(error) => error.message
  })
  let bad_json = parse.parse_film_page(model.FilmPageInput(
    html: (fixtures / "companion-2025.html").read_text()?,
    jsonText: "[]",
    statsHtml: (fixtures / "companion-2025.stats.html").read_text()?,
    histogramHtml: (fixtures / "companion-2025.histogram.html").read_text()?,
    capturedAt: CAPTURED_AT,
  ))
  assert "Letterboxd film JSON did not contain an object." in (match bad_json {
    Ok(_) => { fail "expected JSON object error" }
    Err(error) => error.message
  })
}

proc parse_film_page_with_histogram(fixtures: Path, histogram: Str) -> Result[model.ParsedFilmPage, Error] {
  parse.parse_film_page(model.FilmPageInput(
    html: (fixtures / "companion-2025.html").read_text()?,
    jsonText: (fixtures / "companion-2025.json").read_text()?,
    statsHtml: (fixtures / "companion-2025.stats.html").read_text()?,
    histogramHtml: histogram,
    capturedAt: CAPTURED_AT,
  ))
}
