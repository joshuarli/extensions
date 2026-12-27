use browser
use control
use model
use page
use support

const CAPTURED_AT = "2026-01-01T00:00:00.000Z"

type UrlSet = {html: Str, json: Str, stats: Str?, histogram: Str?}
type PageRequest = {
  op: Str,
  origin: Str,
  base: Str,
  rate: Int,
  pause_ms: Int,
  recovery: List[Int],
  server_retries: Int,
  server_backoff_ms: Int,
  fetch_timeout_ms: Int,
  films: List[Str]?,
  pages: List[Str]?,
  capturedAt: Str?,
  urls: UrlSet?,
  url: Str?,
}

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

const SERVER_JS = r"""
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const fixtures = process.argv[1];
const portFile = process.argv[2];
const counts = new Map();
const bump = (key) => { const value = (counts.get(key) || 0) + 1; counts.set(key, value); return value; };
const read = (name) => fs.readFileSync(path.join(fixtures, name), "utf8");
const generated = {
  "no-body.html": () => read("companion-2025.html").replaceAll("js-review-body", "js-removed-body"),
  "empty-film.html": () => "<html><head></head><body></body></html>",
  "no-title.html": () => '<html><head><link rel="canonical" href="https://letterboxd.com/film/test-2025/"></head><body></body></html>',
  "empty-json.json": () => "{}",
  "missing-id.json": () => '{"name":"Test"}',
  "bad-json.json": () => "[]",
  "bad-histogram.html": () => '<html><body><div class="rating-histogram"><a class="barcolumn" title="1 rating"></a><a class="barcolumn" title="2 ratings"></a></div></body></html>',
  "unreadable-histogram.html": () => '<html><body><div class="rating-histogram"><a class="barcolumn" title="many"></a></div></body></html>',
  "empty.html": () => "   ",
};
const server = http.createServer((request, response) => {
  const incoming = new URL(request.url, "http://127.0.0.1");
  const pathname = incoming.pathname;
  const send = (status, body, headers = {}) => { response.writeHead(status, headers); response.end(body); };
  const html = (status, body, headers = {}) => send(status, body, { "content-type": "text/html; charset=utf-8", ...headers });
  if (pathname.startsWith("/fixtures/")) {
    const name = pathname.slice("/fixtures/".length);
    if (Object.hasOwn(generated, name)) { html(200, generated[name]()); return; }
    const file = path.join(fixtures, path.basename(name));
    if (fs.existsSync(file)) {
      const type = name.endsWith(".json") ? "application/json" : "text/html; charset=utf-8";
      send(200, fs.readFileSync(file), { "content-type": type });
      return;
    }
  }
  if (pathname === "/films/") { html(200, "<html><body>films</body></html>"); return; }
  if (pathname === "/sign-in/") { html(200, "<html><body>sign in</body></html>"); return; }
  if (pathname === "/outside-target") { html(200, "<html>outside</html>", { "access-control-allow-origin": "*" }); return; }
  if (pathname === "/s/full-text/viewing:810476685/") { html(200, read("ne-zha-2-review-810476685-full.html")); return; }
  const filmMatch = /^\/film\/([^/]+)\/(json\/)?$/.exec(pathname);
  if (filmMatch) {
    const slug = filmMatch[1];
    const json = filmMatch[2] !== undefined;
    if (slug === "session-film") {
      if (!json && bump("session-page") === 1) { send(302, "", { location: "/sign-in/" }); return; }
      send(json ? 200 : 200, json ? read("companion-2025.json") : read("companion-2025.html"), { "content-type": json ? "application/json" : "text/html; charset=utf-8" });
      return;
    }
    if (slug === "server-film") {
      if (!json && bump("server-page") === 1) { html(500, "<html>oops</html>"); return; }
      send(200, json ? read("companion-2025.json") : read("companion-2025.html"), { "content-type": json ? "application/json" : "text/html; charset=utf-8" });
      return;
    }
    if (slug === "outside-film") {
      send(302, "", { location: `http://127.0.0.1:${outsidePort}/outside-target` });
      return;
    }
    if (slug === "challenge-film") {
      if (!json) { html(200, "<html><head><title>Just a moment...</title></head><body></body></html>"); return; }
      send(200, read("companion-2025.json"), { "content-type": "application/json" });
      return;
    }
    if (slug === "notfound-film") { html(404, "<html>missing</html>"); return; }
    const fixture = json ? `${slug}.json` : `${slug}.html`;
    const file = path.join(fixtures, fixture);
    if (fs.existsSync(file)) {
      send(200, fs.readFileSync(file), { "content-type": json ? "application/json" : "text/html; charset=utf-8" });
      return;
    }
  }
  const csi = /^\/csi\/film\/([^/]+)\/(stats|rating-histogram)\/?$/.exec(pathname);
  if (csi) {
    const slug = csi[1] === "session-film" || csi[1] === "server-film" || csi[1] === "challenge-film" || csi[1] === "outside-film" ? "companion-2025" : csi[1];
    const fixture = csi[2] === "stats" ? `${slug}.stats.html` : `${slug}.histogram.html`;
    const file = path.join(fixtures, fixture);
    if (fs.existsSync(file)) { html(200, fs.readFileSync(file, "utf8")); return; }
  }
  html(404, "<html>missing</html>");
});
const second = http.createServer((request, response) => {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "access-control-allow-origin": request.headers.origin || "*",
    "access-control-allow-credentials": "true",
  });
  response.end("<html>outside</html>");
});
let outsidePort = 0;
second.listen(0, "127.0.0.1", () => {
  outsidePort = second.address().port;
  server.listen(0, "127.0.0.1", () => fs.writeFileSync(portFile, String(server.address().port) + "\n"));
});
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

proc base_request(op: Str, base: Str) -> PageRequest {
  PageRequest(
    op:,
    origin: "https://letterboxd.com",
    base:,
    rate: 0,
    pause_ms: 0,
    recovery: [0, 0],
    server_retries: 1,
    server_backoff_ms: 1,
    fetch_timeout_ms: 5000,
    films: null,
    pages: null,
    capturedAt: null,
    urls: null,
    url: null,
  )
}

proc parse_film_request(base: Str, urls: UrlSet) -> PageRequest {
  let start = base_request("parse-film", base)
  {...start, capturedAt: CAPTURED_AT, urls: urls}
}

proc parse_full_request(base: Str, url: Str) -> PageRequest {
  let start = base_request("parse-full-review", base)
  {...start, url: url}
}

proc films_request(base: Str, films: List[Str]) -> PageRequest {
  let start = base_request("films", base)
  {...start, films: films, capturedAt: CAPTURED_AT}
}

proc index_request(base: Str, pages: List[Str]) -> PageRequest {
  let start = base_request("index", base)
  {...start, pages: pages}
}

proc error_message(value: Any) -> Str {
  match json.get(value, ["error"], "").require(Str) {
    Ok(message) => message ?? ""
    Err(_) => ""
  }
}

proc wait_for_file(path: Path, deadline_ms: Int = 15000) -> Result[Str, Error] {
  let deadline = time.now() + deadline_ms
  while time.now() < deadline {
    if path.exists()? {
      let text = path.read_text()?.trim()
      if text != "" { return text }
    }
    time.sleep(20ms)
  }
  fail f"Timed out waiting for {path.display()}"
}

pure has_note(notes: List[Str], text: Str) -> Bool {
  for note in notes { if text in note { return true } }
  false
}

proc same(value: Any, expected: Any, label: Str) -> Result[Unit, Error] {
  let actual_text = json.encode(value)?
  let expected_text = json.encode(expected)?
  assert actual_text == expected_text, label
  Ok(())
}

test page_js_in_real_browser_matches_typescript_and_page_rules { |ctx|
  let binary = e"SHADOWDRIVER_CHROMIUM_BINARY" ?? ""
  if binary == "" {
    return test.skip("Set SHADOWDRIVER_CHROMIUM_BINARY to a Chromium executable to run the real shadowdriver-tab page.js differential test.")
  }
  let binary_exists = match fp"{binary}".is_file() {
    Ok(found) => found
    Err(_) => false
  }
  if !binary_exists {
    return test.skip(f"SHADOWDRIVER_CHROMIUM_BINARY is not an executable file: {binary}")
  }
  let dir = test.temp_dir(ctx)?
  let fixtures = fixtures_of(ctx)?
  let expected = typescript_fixtures(ctx)?
  let port_file = dir / "port"
  let server_pid = process.spawn(process.command_argv("node", ["node", "-e", SERVER_JS, fixtures.display(), port_file.display()], detach: true))?.pid
  var chrome_pid: Int? = null
  var tab: browser.Tab? = null
  let outcome: Result[Unit, Error] = try {
    let port = wait_for_file(port_file)?
    let origin = f"http://127.0.0.1:{port}"
    let profile = dir / "profile"
    profile.mkdir()?
    let chrome = process.spawn(process.command_argv(binary, [
      binary, "--headless", "--remote-debugging-port=0",
      f"--user-data-dir={profile.display()}", "--use-mock-keychain", "--password-store=basic", "about:blank",
    ], detach: true))?
    chrome_pid = chrome.pid
    let active = wait_for_file(profile / "DevToolsActivePort")?
    let cdp_port = active.split("\n")[0].trim()
    let cdp_url = f"http://127.0.0.1:{cdp_port}"
    let run_ = control.start(0)?
    let opened = browser.open(run_, browser.driver()?, cdp_url, origin)?
    tab = opened
    let _ = browser.navigate(opened, origin + "/films/", 10000)?
    let base = origin
    for slug in ["companion-2025", "missing-you-2025", "ne-zha-2"] {
      let urls = UrlSet(
        html: f"{base}/fixtures/{slug}.html",
        json: f"{base}/fixtures/{slug}.json",
        stats: f"{base}/fixtures/{slug}.stats.html",
        histogram: f"{base}/fixtures/{slug}.histogram.html",
      )
      let found = page.call(opened, parse_film_request(base, urls), 30000)?.require(Map[Any])?
      assert json.get(found, ["kind"], "") == "ok", f"parse-film {slug}: {error_message(found)}"
      same(json.get(found, ["parsed"], null), json.get(expected, ["films", slug], null), slug)?
    }
    let empty_urls = UrlSet(
      html: f"{base}/fixtures/companion-2025.html", json: f"{base}/fixtures/companion-2025.json",
      stats: f"{base}/fixtures/companion-2025.stats.html", histogram: f"{base}/fixtures/melissa-villasenor-welpwhat-now.histogram.html",
    )
    let empty_found = page.call(opened, parse_film_request(base, empty_urls), 30000)?.require(Map[Any])?
    assert json.get(empty_found, ["kind"], "") == "ok"
    same(json.get(empty_found, ["parsed", "film", "ratings", "distribution"], null), json.get(expected, ["emptyHistogram"], null), "empty histogram")?
    let no_body_urls = UrlSet(
      html: f"{base}/fixtures/no-body.html", json: f"{base}/fixtures/companion-2025.json",
      stats: f"{base}/fixtures/companion-2025.stats.html", histogram: f"{base}/fixtures/companion-2025.histogram.html",
    )
    let no_body_found = page.call(opened, parse_film_request(base, no_body_urls), 30000)?.require(Map[Any])?
    same(json.get(no_body_found, ["parsed", "film"], null), json.get(expected, ["noBody"], null), "no body")?
    let full_found = page.call(opened, parse_full_request(base, f"{base}/fixtures/ne-zha-2-review-810476685-full.html"), 30000)?.require(Map[Any])?
    same(json.get(full_found, ["full"], null), json.get(expected, ["fullReview"], null), "full review")?
    let index_found = page.call(opened, index_request(origin, [f"{base}/fixtures/release-index-2025-page-1.html"]), 30000)?.require(List[model.IndexPageResult])?
    assert index_found.len() == 1 and index_found[0].kind == "ok"
    same(index_found[0].page, json.get(expected, ["index"], null), "release index")?
    let slugs = ["companion-2025", "missing-you-2025", "ne-zha-2"]
    var film_urls: List[Str] = []
    for slug in slugs { film_urls += [f"https://letterboxd.com/film/{slug}/"] }
    let batch = page.call(opened, films_request(origin, film_urls), 60000)?.require(List[model.FilmPageResult])?
    assert batch.len() == 3
    for index in range(3) {
      let detail = batch[index].error ?? "error"
      assert batch[index].kind == "ok", f"{slugs[index]}: {detail}"
      same(batch[index].film, support.recorded_film(slugs[index])?, slugs[index])?
    }
    let faults = page.call(opened, films_request(origin, [
      "https://letterboxd.com/film/session-film/",
      "https://letterboxd.com/film/server-film/",
      "https://letterboxd.com/film/outside-film/",
      "https://letterboxd.com/film/challenge-film/",
      "https://letterboxd.com/film/notfound-film/",
      "https://letterboxd.com/film/companion-2025/",
    ]), 60000)?.require(List[model.FilmPageResult])?
    assert faults.len() == 6
    assert faults[0].kind == "ok" and (faults[0].film?.title ?? "") == "Companion"
    assert has_note(faults[0].notes, "Letterboxd session expired; refreshing browser clearance with a real navigation.")
    assert has_note(faults[0].notes, "Waiting 0s for the session to recover before retrying.")
    assert faults[1].kind == "ok" and has_note(faults[1].notes, "Letterboxd returned a server error; retrying in 0.001s.")
    let outside_error = faults[2].error ?? ""
    let outside_detail = f"{faults[2].kind}: {outside_error}"
    assert faults[2].kind == "error" and (faults[2].error ?? "").starts_with("Letterboxd redirected outside https://letterboxd.com: http://127.0.0.1:"), outside_detail
    assert faults[3].kind == "challenge" and (faults[3].challengeUrl ?? "").ends_with("/film/challenge-film/")
    assert faults[4].kind == "error" and "HTTP 404" in (faults[4].error ?? "")
    assert faults[5].kind == "ok" and (faults[5].film?.ids?.slug ?? "") == "companion-2025"
    let bad_canonical = page.call(opened, parse_film_request(base, UrlSet(
      html: f"{base}/fixtures/empty-film.html", json: f"{base}/fixtures/empty-json.json", stats: null, histogram: null,
    )), 30000)?.require(Map[Any])?
    assert "no valid canonical film URL" in error_message(bad_canonical)
    let no_title = page.call(opened, parse_film_request(base, UrlSet(
      html: f"{base}/fixtures/no-title.html", json: f"{base}/fixtures/empty-json.json", stats: null, histogram: null,
    )), 30000)?.require(Map[Any])?
    assert "no movie title: https://letterboxd.com/film/test-2025/" in error_message(no_title)
    let no_id = page.call(opened, parse_film_request(base, UrlSet(
      html: f"{base}/fixtures/no-title.html", json: f"{base}/fixtures/missing-id.json", stats: null, histogram: null,
    )), 30000)?.require(Map[Any])?
    assert "no numeric film id: https://letterboxd.com/film/test-2025/" in error_message(no_id)
    let bad_histogram = page.call(opened, parse_film_request(base, UrlSet(
      html: f"{base}/fixtures/companion-2025.html", json: f"{base}/fixtures/companion-2025.json",
      stats: f"{base}/fixtures/companion-2025.stats.html", histogram: f"{base}/fixtures/bad-histogram.html",
    )), 30000)?.require(Map[Any])?
    assert "2 rating histogram buckets instead of 10" in error_message(bad_histogram)
    let unreadable_histogram = page.call(opened, parse_film_request(base, UrlSet(
      html: f"{base}/fixtures/companion-2025.html", json: f"{base}/fixtures/companion-2025.json",
      stats: f"{base}/fixtures/companion-2025.stats.html", histogram: f"{base}/fixtures/unreadable-histogram.html",
    )), 30000)?.require(Map[Any])?
    assert "unreadable rating histogram count" in error_message(unreadable_histogram)
    let bad_json = page.call(opened, parse_film_request(base, UrlSet(
      html: f"{base}/fixtures/companion-2025.html", json: f"{base}/fixtures/bad-json.json", stats: null, histogram: null,
    )), 30000)?.require(Map[Any])?
    assert "film JSON did not contain an object" in error_message(bad_json)
    let empty_full = page.call(opened, parse_full_request(base, f"{base}/fixtures/empty.html"), 30000)?.require(Map[Any])?
    assert "full review text was empty" in error_message(empty_full)
    Ok(())
  }
  if let opened = tab { let _ = browser.close(opened) }
  if let pid = chrome_pid { let _ = process.kill(pid, "TERM") }
  let _ = process.kill(server_pid, "TERM")
  time.sleep(200ms)
  outcome
}
