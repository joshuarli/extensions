##! Letterboxd fetches, retries, session recovery, challenges and film reads.

use browser
use control
use model
use operations
use parse

## Retry, pacing and wait rules for a run.
export type Timing = {
  recovery: List[Int],
  server_retries: Int,
  server_backoff_ms: Int,
  challenge_wait_ms: Int,
  challenge_poll_ms: Int,
  fetch_timeout_ms: Int,
  navigation_timeout_ms: Int,
  page_delay_ms: Int,
  film_concurrency: Int,
  rate: Int,
}

## Default timing rules matching the TypeScript client.
export const DEFAULT_TIMING = Timing(
  recovery: [20000, 60000],
  server_retries: 2,
  server_backoff_ms: 5000,
  challenge_wait_ms: 300000,
  challenge_poll_ms: 1000,
  fetch_timeout_ms: 30000,
  navigation_timeout_ms: 30000,
  page_delay_ms: 250,
  film_concurrency: 4,
  rate: 0,
)

## One connected Letterboxd browser session.
export type Client = {tab: browser.Tab, run_: control.Run, timing: Timing, state: SqliteDb}

const CLOUDFLARE = rx"(?i)<title>\s*(?:just a moment|checking your browser)|id=[\x22'](?:challenge-form|cf-challenge-running)[\x22']"
const AUTH_PATH = rx"^/(?:sign-in|login)/?$"
const FILM_PATH = rx"^https://letterboxd\.com/film/([^/]+)/$"
const NAVIGATION_ERROR = rx"(?i)navigat|context was destroyed"

pure seconds_text(ms: Int) -> Str {
  let whole = ms / 1000
  let rem = ms % 1000
  if rem == 0 { return f"{whole}" }
  var fraction = f"{rem + 1000}"[1..]
  while fraction.ends_with("0") { fraction = fraction.byte_slice(0, fraction.byte_len() - 1) }
  f"{whole}.{fraction}"
}

## Open the hidden tab and prepare pacing.
export proc connect(run_: control.Run, cdp_url: Str, timing: Timing = DEFAULT_TIMING) -> Result[Client, Error] {
  control.check(run_)?
  if timing.rate < 0 or timing.rate > 100 {
    fail "Request rate must be between 0 (unlimited) and 100 per second."
  }
  if timing.film_concurrency < 1 or timing.film_concurrency > 16 {
    fail "Film concurrency must be an integer between 1 and 16."
  }
  let state = sqlite.memory()?
  let _ = state.execute("CREATE TABLE rate (next_start INTEGER)")?
  let _ = state.execute("INSERT INTO rate VALUES (0)")?
  let tab = browser.open(run_, browser.driver()?, cdp_url, operations.ORIGIN)?
  Ok(Client(tab:, run_:, timing:, state:))
}

## Close the hidden tab.
export proc close(client: Client) -> Result[Unit, Error] {
  browser.close(client.tab)
}

proc pace(client: Client, request_count: Int) -> Result[Unit, Error] {
  let per_sec = client.timing.rate
  if per_sec <= 0 { return Ok(()) }
  let now = time.now()
  let next_start = client.state.query("SELECT next_start FROM rate")?.rows[0][0].require(Int)?
  let start = if now > next_start { now } else { next_start }
  let step = (request_count * 1000 + per_sec - 1) / per_sec
  let _ = client.state.execute("UPDATE rate SET next_start = ?", [start + step])?
  let wait_ms = start - now
  if wait_ms > 0 { control.pause(client.run_, wait_ms)? }
  Ok(())
}

## Whether a response is a Cloudflare challenge page.
export pure is_cloudflare_challenge(response: model.FetchedText) -> Bool {
  response.cfMitigated == "challenge" or CLOUDFLARE.matches(response.text)
}

## Whether a response means the browser session is unusable.
export proc is_session_failure(response: model.FetchedText) -> Result[Bool, Error] {
  if response.status == 429 { return true }
  if is_cloudflare_challenge(response) { return true }
  let origin = operations.url_origin_of(response.url)?
  if origin != operations.ORIGIN { return false }
  let path = operations.url_pathname(response.url)?
  AUTH_PATH.matches(path)
}

## Reject a challenge, redirect or non-2xx response.
export proc check_fetched(response: model.FetchedText) -> Result[Unit, Error] {
  if is_cloudflare_challenge(response) {
    fail "Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry."
  }
  let origin = operations.url_origin_of(response.url)?
  if origin != operations.ORIGIN {
    fail f"Letterboxd redirected outside {operations.ORIGIN}: {origin}"
  }
  let path = operations.url_pathname(response.url)?
  if AUTH_PATH.matches(path) {
    fail "Letterboxd redirected to sign-in for a public page. Sign-in is required for this route."
  }
  if response.status < 200 or response.status >= 300 {
    fail f"Letterboxd returned HTTP {response.status} for {response.url}"
  }
  Ok(())
}

proc raw_fetch_texts(client: Client, urls: List[Str]) -> Result[List[model.FetchedText], Error] {
  control.check(client.run_)?
  var targets: List[Str] = []
  for url in urls { targets += [operations.letterboxd_url(url)?] }
  browser.fetch_texts(client.tab, targets, client.timing.fetch_timeout_ms)
}

proc refresh_session(client: Client, backoff_ms: Int) -> Result[Unit, Error] {
  control.status_line("Letterboxd session expired; refreshing browser clearance with a real navigation.")?
  control.check(client.run_)?
  let final_url = browser.navigate(client.tab, operations.ORIGIN + "/films/", client.timing.navigation_timeout_ms)?
  if final_url == "" { fail "Letterboxd session refresh navigation returned no response." }
  control.status_line(f"Waiting {seconds_text(backoff_ms)}s for the session to recover before retrying.")?
  control.pause(client.run_, backoff_ms)
}

## Fetch a batch of Letterboxd URLs with session, server-error and rate handling.
export proc fetch_texts(client: Client, urls: List[Str]) -> Result[List[model.FetchedText], Error] {
  var session_attempts = 0
  var server_retries = 0
  while true {
    pace(client, urls.len())?
    let responses = raw_fetch_texts(client, urls)?
    var session_failed = false
    var server_failed = false
    for response in responses {
      if is_session_failure(response)? { session_failed = true }
      if response.status >= 500 { server_failed = true }
    }
    if session_failed {
      if session_attempts >= client.timing.recovery.len() {
        for response in responses { check_fetched(response)? }
        return Ok(responses)
      }
      refresh_session(client, client.timing.recovery[session_attempts])?
      session_attempts += 1
      continue
    }
    if server_failed and server_retries < client.timing.server_retries {
      server_retries += 1
      control.status_line(f"Letterboxd returned a server error; retrying in {seconds_text(client.timing.server_backoff_ms)}s.")?
      control.pause(client.run_, client.timing.server_backoff_ms)?
      continue
    }
    for response in responses { check_fetched(response)? }
    return Ok(responses)
  }
  fail "unreachable"
}

## Fetch one Letterboxd URL.
export proc fetch_text(client: Client, url: Str) -> Result[model.FetchedText, Error] {
  let responses = fetch_texts(client, [url])?
  if responses.is_empty() { fail f"Letterboxd fetch returned no response for {url}" }
  Ok(responses[0])
}

proc load_via_navigation(client: Client, target: Str) -> Result[model.FetchedText, Error] {
  let outcome = try {
    let url = browser.navigate(client.tab, target, client.timing.navigation_timeout_ms)?
    url
  }
  var final_url = ""
  match outcome {
    Ok(url) => final_url = url
    Err(error) => {
      if "unexpected origin" in error.message {
        fail f"Letterboxd redirected outside {operations.ORIGIN}: unknown origin"
      }
      return Err(error)
    }
  }
  if final_url == "" { fail f"Letterboxd navigation returned no response: {target}" }
  let page = browser.page_content(client.tab)?
  let status = if page.status > 0 { page.status } else { 200 }
  Ok(model.FetchedText(status:, url: page.url, cfMitigated: null, text: page.html))
}

# shadowdriver-tab opens a hidden tab and has no activate command; showing the tab to a person needs one.
proc await_challenge_clearance(client: Client) -> Result[Bool, Error] {
  control.status_line(f"Letterboxd is showing a Cloudflare check. Complete it in the browser window; waiting up to {seconds_text(client.timing.challenge_wait_ms)}s.")?
  let deadline = time.now() + client.timing.challenge_wait_ms
  while time.now() < deadline {
    control.pause(client.run_, client.timing.challenge_poll_ms)?
    match browser.page_content(client.tab) {
      Ok(page) => {
        let response = model.FetchedText(status: 200, url: page.url, cfMitigated: null, text: page.html)
        if !is_cloudflare_challenge(response) { return Ok(true) }
      }
      Err(error) => {
        if NAVIGATION_ERROR.matches(error.message) { continue }
        return Err(error)
      }
    }
  }
  Ok(false)
}

## Navigate the tab to a Letterboxd page and validate it.
export proc navigate(client: Client, url: Str) -> Result[Unit, Error] {
  control.check(client.run_)?
  let target = operations.letterboxd_url(url)?
  let loaded = load_via_navigation(client, target)?
  if is_cloudflare_challenge(loaded) {
    if await_challenge_clearance(client)? {
      let reloaded = load_via_navigation(client, target)?
      check_fetched(reloaded)?
      return Ok(())
    }
  }
  check_fetched(loaded)?
  Ok(())
}

## Read one film page, its JSON, statistics, histogram and any truncated full reviews.
export proc read_film(client: Client, url: Str) -> Result[model.FilmMetadata, Error] {
  control.check(client.run_)?
  let film_url = operations.letterboxd_url(url)?
  let found = FILM_PATH.captures(film_url)
  if found.len() < 2 { fail f"Unrecognized Letterboxd film URL: {film_url}" }
  let slug = found[1]
  let captured_at = control.now()?
  let responses = fetch_texts(client, [
    film_url,
    operations.ORIGIN + f"/film/{slug}/json/",
    operations.ORIGIN + f"/csi/film/{slug}/stats/",
    operations.ORIGIN + f"/csi/film/{slug}/rating-histogram/",
  ])?
  if responses.len() < 4 { fail f"Letterboxd returned an incomplete film response set for {film_url}" }
  let parsed = parse.parse_film_page(model.FilmPageInput(
    html: responses[0].text,
    jsonText: responses[1].text,
    statsHtml: responses[2].text,
    histogramHtml: responses[3].text,
    capturedAt: captured_at,
  ))?
  if parsed.truncatedReviews.is_empty() { return Ok(parsed.film) }
  let full_urls = [review.fullTextUrl for review in parsed.truncatedReviews]
  let full_responses = fetch_texts(client, full_urls)?
  var bodies: Map[Str] = {}
  for index in range(parsed.truncatedReviews.len()) {
    let review = parsed.truncatedReviews[index]
    if index >= full_responses.len() { fail f"Letterboxd returned no full review text for {review.viewingId}" }
    let full = parse.parse_full_review_text(full_responses[index].text)?
    bodies = bodies.set(review.viewingId, full.bodyHtml)
  }
  var reviews: List[model.PopularReview] = []
  for review in parsed.film.popularReviews {
    match bodies.get(review.viewingId) {
      Ok(body) => reviews += [{...review, bodyHtml: body}]
      Err(_) => reviews += [review]
    }
  }
  Ok({...parsed.film, popularReviews: reviews})
}
