use browser
use control
use model
use page
use support

const CAPTURED_AT = "2026-01-01T00:00:00.000Z"

type PageRequest = {
  op: Str,
  base: Str,
  targets: List[Str],
  capturedAt: Str?,
  rate: Int,
  pause_ms: Int,
  fetch_timeout_ms: Int,
}

const TS_SCRIPT = r"""
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const repo = process.env.REPO;
const fixtures = process.env.FIXTURES;
const parse = await import(pathToFileURL(repo + "/letterboxd-client-core/src/parse.ts").href);
const f = (n) => readFileSync(fixtures + "/" + n, "utf8");
const CAPTURED_AT = "2026-01-01T00:00:00.000Z";
const expand = (slug, parsed) => {
  if (parsed.truncatedReviews.length === 0) return parsed.film;
  const bodies = new Map(parsed.truncatedReviews.map((review) => [
    review.viewingId,
    parse.parseFullReviewText(f(slug + "-review-" + review.viewingId + "-full.html")).bodyHtml,
  ]));
  return {
    ...parsed.film,
    popularReviews: parsed.film.popularReviews.map((review) => bodies.has(review.viewingId)
      ? { ...review, bodyHtml: bodies.get(review.viewingId) }
      : review),
  };
};
const readFilm = (slug) => expand(slug, parse.parseFilmPage({
  html: f(slug + ".html"), jsonText: f(slug + ".json"),
  statsHtml: f(slug + ".stats.html"), histogramHtml: f(slug + ".histogram.html"),
  capturedAt: CAPTURED_AT,
}));
const emptyHistogram = parse.parseFilmPage({
  html: f("companion-2025.html"), jsonText: f("companion-2025.json"),
  statsHtml: f("companion-2025.stats.html"), histogramHtml: f("melissa-villasenor-welpwhat-now.histogram.html"),
  capturedAt: CAPTURED_AT,
}).film;
const noBody = parse.parseFilmPage({
  html: f("companion-2025.html").replaceAll("js-review-body", "js-removed-body"),
  jsonText: f("companion-2025.json"), statsHtml: f("companion-2025.stats.html"),
  histogramHtml: f("companion-2025.histogram.html"), capturedAt: CAPTURED_AT,
}).film;
process.stdout.write(JSON.stringify({
  expectedFilms: {
    "companion-2025": readFilm("companion-2025"),
    "missing-you-2025": readFilm("missing-you-2025"),
    "ne-zha-2": readFilm("ne-zha-2"),
    "empty-histogram": emptyHistogram,
    "no-body": noBody,
  },
  index: parse.parseReleaseIndexPage(f("release-index-2025-page-1.html")),
}));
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
  "empty-review.html": () => read("ne-zha-2.html").replaceAll("/s/full-text/viewing:810476685/", "/s/full-text/viewing:empty/"),
  "empty-film.html": () => "<html><head></head><body></body></html>",
  "no-title.html": () => '<html><head><link rel="canonical" href="https://letterboxd.com/film/test-2025/"></head><body></body></html>',
  "empty-json.json": () => "{}",
  "missing-id.json": () => '{"name":"Test"}',
  "bad-json.json": () => "[]",
  "bad-histogram.html": () => '<html><body><div class="rating-histogram"><a class="barcolumn" title="1 rating"></a><a class="barcolumn" title="2 ratings"></a></div></body></html>',
  "unreadable-histogram.html": () => '<html><body><div class="rating-histogram"><a class="barcolumn" title="many"></a></div></body></html>',
  "empty.html": () => "   ",
};
const body = (name) => Object.hasOwn(generated, name) ? generated[name]() : read(name);
const customFilms = {
  "empty-histogram": { html: "companion-2025.html", json: "companion-2025.json", stats: "companion-2025.stats.html", histogram: "melissa-villasenor-welpwhat-now.histogram.html" },
  "no-body": { html: "no-body.html", json: "companion-2025.json", stats: "companion-2025.stats.html", histogram: "companion-2025.histogram.html" },
  "bad-canonical": { html: "empty-film.html", json: "empty-json.json" },
  "bad-title": { html: "no-title.html", json: "empty-json.json" },
  "bad-id": { html: "no-title.html", json: "missing-id.json" },
  "bad-histogram": { html: "companion-2025.html", json: "companion-2025.json", stats: "companion-2025.stats.html", histogram: "bad-histogram.html" },
  "unreadable-histogram": { html: "companion-2025.html", json: "companion-2025.json", stats: "companion-2025.stats.html", histogram: "unreadable-histogram.html" },
  "bad-json": { html: "companion-2025.html", json: "bad-json.json" },
  "empty-review": { html: "empty-review.html", json: "ne-zha-2.json", stats: "ne-zha-2.stats.html", histogram: "ne-zha-2.histogram.html" },
};
const server = http.createServer((request, response) => {
  const incoming = new URL(request.url, "http://127.0.0.1");
  const pathname = incoming.pathname;
  const send = (status, text, headers = {}) => { response.writeHead(status, headers); response.end(text); };
  const html = (status, text, headers = {}) => send(status, text, { "content-type": "text/html; charset=utf-8", ...headers });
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
  if (pathname === "/s/full-text/viewing:empty/") { html(200, generated["empty.html"]()); return; }
  const filmMatch = /^\/film\/([^/]+)\/(json\/)?$/.exec(pathname);
  if (filmMatch) {
    const slug = filmMatch[1];
    const json = filmMatch[2] !== undefined;
    if (Object.hasOwn(customFilms, slug)) {
      const entry = customFilms[slug];
      const name = json ? entry.json : entry.html;
      send(200, body(name), { "content-type": json ? "application/json" : "text/html; charset=utf-8" });
      return;
    }
    if (slug === "session-film") {
      if (!json && bump("session-page") === 1) { send(302, "", { location: "/sign-in/" }); return; }
      send(200, json ? read("companion-2025.json") : read("companion-2025.html"), { "content-type": json ? "application/json" : "text/html; charset=utf-8" });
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
    const slug = csi[1];
    if (Object.hasOwn(customFilms, slug)) {
      const entry = customFilms[slug];
      const name = csi[2] === "stats" ? entry.stats : entry.histogram;
      html(200, name ? body(name) : "<html><body></body></html>");
      return;
    }
    const mapped = slug === "session-film" || slug === "server-film" || slug === "challenge-film" || slug === "outside-film" ? "companion-2025" : slug;
    const fixture = csi[2] === "stats" ? `${mapped}.stats.html` : `${mapped}.histogram.html`;
    const file = path.join(fixtures, fixture);
    if (fs.existsSync(file)) { html(200, fs.readFileSync(file, "utf8")); return; }
    html(200, "<html><body></body></html>");
    return;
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

proc films_request(base: Str, films: List[Str]) -> PageRequest {
  PageRequest(op: "films", base:, targets: films, capturedAt: CAPTURED_AT, rate: 0, pause_ms: 0, fetch_timeout_ms: 5000)
}

proc index_request(base: Str, pages: List[Str]) -> PageRequest {
  PageRequest(op: "index", base:, targets: pages, capturedAt: null, rate: 0, pause_ms: 0, fetch_timeout_ms: 5000)
}

proc wait_for_file(path: Path, deadline_ms: Int = 15000) -> Result[Str, Error] {
  let deadline = time.now() + deadline_ms
  while time.now() < deadline {
    if path.exists()? {
      let text = path.read_text()?.trim()
      if text != "" { return text }
    }
    time.sleep(time.millis(20))
  }
  fail f"Timed out waiting for {path.display()}"
}

proc error_message(value: Any) -> Str {
  match json.get(value, ["error"], "").require(Str) {
    Ok(message) => message ?? ""
    Err(_) => ""
  }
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
    let slugs = ["companion-2025", "missing-you-2025", "ne-zha-2", "empty-histogram", "no-body"]
    var film_targets: List[Str] = []
    for slug in slugs { film_targets += [f"https://letterboxd.com/film/{slug}/"] }
    let batch = page.call(opened, films_request(origin, film_targets), 60000)?.require(List[model.FilmPageResult])?
    assert batch.len() == slugs.len()
    for index in range(slugs.len()) {
      let detail = batch[index].error ?? "error"
      assert batch[index].kind == "ok", f"{slugs[index]}: {detail}"
      same(batch[index].film, json.get(expected, ["expectedFilms", slugs[index]], null), slugs[index])?
    }
    let index_found = page.call(opened, index_request(origin, [f"{base}/fixtures/release-index-2025-page-1.html"]), 30000)?.require(List[model.IndexPageResult])?
    assert index_found.len() == 1 and index_found[0].kind == "ok"
    same(index_found[0].page, json.get(expected, ["index"], null), "release index")?
    let faults = page.call(opened, films_request(origin, [
      "https://letterboxd.com/film/session-film/",
      "https://letterboxd.com/film/server-film/",
      "https://letterboxd.com/film/outside-film/",
      "https://letterboxd.com/film/challenge-film/",
      "https://letterboxd.com/film/notfound-film/",
      "https://letterboxd.com/film/companion-2025/",
    ]), 60000)?.require(List[model.FilmPageResult])?
    assert faults.len() == 6
    assert faults[0].kind == "session" and (faults[0].error ?? "") == "Letterboxd redirected to sign-in for a public page. Sign-in is required for this route."
    assert faults[1].kind == "server" and "HTTP 500" in (faults[1].error ?? "")
    let outside_error = faults[2].error ?? ""
    assert faults[2].kind == "error" and outside_error.starts_with("Letterboxd redirected outside https://letterboxd.com: http://127.0.0.1:"), outside_error
    assert faults[3].kind == "challenge" and (faults[3].challengeUrl ?? "").ends_with("/film/challenge-film/")
    assert faults[4].kind == "error" and "HTTP 404" in (faults[4].error ?? "")
    assert faults[5].kind == "ok" and (faults[5].film?.ids?.slug ?? "") == "companion-2025"
    let broken = page.call(opened, films_request(origin, [
      "https://letterboxd.com/film/bad-canonical/",
      "https://letterboxd.com/film/bad-title/",
      "https://letterboxd.com/film/bad-id/",
      "https://letterboxd.com/film/bad-histogram/",
      "https://letterboxd.com/film/unreadable-histogram/",
      "https://letterboxd.com/film/bad-json/",
      "https://letterboxd.com/film/empty-review/",
    ]), 60000)?.require(List[model.FilmPageResult])?
    assert broken.len() == 7
    assert "no valid canonical film URL" in (broken[0].error ?? "")
    assert "no movie title: https://letterboxd.com/film/test-2025/" in (broken[1].error ?? "")
    assert "no numeric film id: https://letterboxd.com/film/test-2025/" in (broken[2].error ?? "")
    assert "2 rating histogram buckets instead of 10" in (broken[3].error ?? "")
    assert "unreadable rating histogram count" in (broken[4].error ?? "")
    assert "film JSON did not contain an object" in (broken[5].error ?? "")
    assert "full review text was empty" in (broken[6].error ?? "")
    Ok(())
  }
  if let opened = tab { let _ = browser.close(opened) }
  if let pid = chrome_pid { let _ = process.kill(pid, "TERM") }
  let _ = process.kill(server_pid, "TERM")
  time.sleep(200ms)
  outcome
}
