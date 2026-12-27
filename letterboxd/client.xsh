##! Letterboxd page fetches, challenge handling and XSH record validation.

use browser
use control
use model
use operations
use page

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
export type Client = {tab: browser.Tab, run_: control.Run, timing: Timing, pace: Int}

type FilmRequest = {
  op: Str,
  origin: Str,
  base: Str,
  capturedAt: Str,
  films: List[Str],
  rate: Int,
  pause_ms: Int,
  recovery: List[Int],
  server_retries: Int,
  server_backoff_ms: Int,
  fetch_timeout_ms: Int,
}

type IndexRequest = {
  op: Str,
  origin: Str,
  base: Str,
  pages: List[Str],
  rate: Int,
  pause_ms: Int,
  recovery: List[Int],
  server_retries: Int,
  server_backoff_ms: Int,
  fetch_timeout_ms: Int,
}

type ChallengeRequest = {op: Str, origin: Str, base: Str, url: Str, fetch_timeout_ms: Int}

proc seconds_text(ms: Int) -> Str {
  let whole = ms / 1000
  let rem = ms % 1000
  if rem == 0 { return f"{whole}" }
  var fraction = f"{rem + 1000}"[1..]
  while fraction.ends_with("0") { fraction = fraction.byte_slice(0, fraction.byte_len() - 1) }
  f"{whole}.{fraction}"
}

pure scaled(value: Int, pace: Int) -> Int { value * pace / 100 }

pure scaled_list(values: List[Int], pace: Int) -> List[Int] { [scaled(value, pace) for value in values] }

pure recovery_total(values: List[Int]) -> Int {
  var total = 0
  for value in values { total += value }
  total
}

pure operation_timeout(client: Client, count: Int, capture_recovery: List[Int], server_backoff: Int, pause_ms: Int) -> Int {
  let timing = client.timing
  let attempts = timing.recovery.len() + timing.server_retries + 2
  timing.fetch_timeout_ms * attempts + recovery_total(capture_recovery) + server_backoff * (timing.server_retries + 1) + pause_ms * count + 30000
}

## Open the hidden tab, reach the origin and prepare page.js requests.
export proc connect(run_: control.Run, cdp_url: Str, timing: Timing = DEFAULT_TIMING, pace: Int = 100) -> Result[Client, Error] {
  control.check(run_)?
  if timing.rate < 0 or timing.rate > 100 {
    fail "Request rate must be between 0 (unlimited) and 100 per second."
  }
  if timing.film_concurrency < 1 or timing.film_concurrency > 16 {
    fail "Film concurrency must be an integer between 1 and 16."
  }
  let tab = browser.open(run_, browser.driver()?, cdp_url, operations.ORIGIN)?
  let reached = try {
    let _ = browser.navigate(tab, operations.ORIGIN + "/films/", timing.navigation_timeout_ms)?
    Ok(())
  }
  match reached {
    Ok(_) => Ok(Client(tab:, run_:, timing:, pace:)),
    Err(error) => {
      let _ = browser.close(tab)
      Err(error)
    }
  }
}

## Close the hidden tab.
export proc close(client: Client) -> Result[Unit, Error] {
  browser.close(client.tab)
}

proc print_notes(notes: List[Str]) -> Result[Unit, Error] {
  for note in notes { control.status_line(note)? }
  Ok(())
}

proc film_request(client: Client, urls: List[Str], captured_at: Str) -> FilmRequest {
  let timing = client.timing
  let recovery = scaled_list(timing.recovery, client.pace)
  let pause_ms = scaled(timing.page_delay_ms, client.pace)
  let server_backoff = scaled(timing.server_backoff_ms, client.pace)
  FilmRequest(
    op: "films",
    origin: operations.ORIGIN,
    base: client.tab.origin,
    capturedAt: captured_at,
    films: urls,
    rate: timing.rate,
    pause_ms:,
    recovery:,
    server_retries: timing.server_retries,
    server_backoff_ms: server_backoff,
    fetch_timeout_ms: timing.fetch_timeout_ms,
  )
}

proc index_request(client: Client, urls: List[Str]) -> IndexRequest {
  let timing = client.timing
  let recovery = scaled_list(timing.recovery, client.pace)
  let pause_ms = scaled(timing.page_delay_ms, client.pace)
  let server_backoff = scaled(timing.server_backoff_ms, client.pace)
  IndexRequest(
    op: "index",
    origin: operations.ORIGIN,
    base: client.tab.origin,
    pages: urls,
    rate: timing.rate,
    pause_ms:,
    recovery:,
    server_retries: timing.server_retries,
    server_backoff_ms: server_backoff,
    fetch_timeout_ms: timing.fetch_timeout_ms,
  )
}

proc raw_film_results(client: Client, urls: List[Str], captured_at: Str) -> Result[List[model.FilmPageResult], Error] {
  let request = film_request(client, urls, captured_at)
  let timeout = operation_timeout(client, urls.len(), request.recovery, request.server_backoff_ms, request.pause_ms)
  let found = page.call(client.tab, request, timeout)?
  found.require(List[model.FilmPageResult])
}

proc raw_index_results(client: Client, urls: List[Str]) -> Result[List[model.IndexPageResult], Error] {
  let request = index_request(client, urls)
  let timeout = operation_timeout(client, urls.len(), request.recovery, request.server_backoff_ms, request.pause_ms)
  let found = page.call(client.tab, request, timeout)?
  found.require(List[model.IndexPageResult])
}

proc challenge_clear(client: Client, url: Str) -> Result[Bool, Error] {
  let request = ChallengeRequest(
    op: "challenge",
    origin: operations.ORIGIN,
    base: client.tab.origin,
    url:,
    fetch_timeout_ms: client.timing.fetch_timeout_ms,
  )
  let found = page.call(client.tab, request, client.timing.fetch_timeout_ms + 15000)?
  let state = found.require(model.ChallengeState)?
  state.clear
}

proc await_challenge(client: Client, url: Str) -> Result[Bool, Error] {
  let timing = client.timing
  control.status_line(f"Letterboxd is showing a Cloudflare check. Complete it in the browser window; waiting up to {seconds_text(timing.challenge_wait_ms)}s.")?
  browser.show(client.tab, url, timing.navigation_timeout_ms)?
  let outcome: Result[Bool, Error] = try {
    let deadline = time.now() + timing.challenge_wait_ms
    var clear = false
    while time.now() < deadline {
      control.pause(client.run_, timing.challenge_poll_ms)?
      if challenge_clear(client, url)? {
        clear = true
        break
      }
    }
    clear
  }
  let hidden = browser.hide(client.tab)
  match outcome {
    Err(error) => {
      let _ = hidden
      Err(error)
    }
    Ok(clear) => {
      hidden?
      Ok(clear)
    }
  }
}

proc challenge_timeout_result(url: Str) -> model.FilmPageResult {
  model.FilmPageResult(
    url:,
    kind: "error",
    film: null,
    error: "Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry.",
    challengeUrl: null,
    notes: [],
  )
}

proc challenge_timeout_index_result(url: Str) -> model.IndexPageResult {
  model.IndexPageResult(
    url:,
    kind: "error",
    page: null,
    error: "Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry.",
    challengeUrl: null,
    notes: [],
  )
}

proc resolve_challenge_film(client: Client, result: model.FilmPageResult, captured_at: Str) -> Result[List[model.FilmPageResult], Error> {
  let target = result.challengeUrl ?? result.url
  let clear = await_challenge(client, target)?
  if !clear { return Ok([challenge_timeout_result(result.url)]) }
  let retried = raw_film_results(client, [result.url], captured_at)?
  var out: List[model.FilmPageResult] = []
  for second in retried {
    print_notes(second.notes)?
    if second.kind == "challenge" {
      out += [challenge_timeout_result(second.url)]
    } else {
      out += [second]
    }
  }
  Ok(out)
}

proc resolve_challenge_index(client: Client, result: model.IndexPageResult) -> Result[List[model.IndexPageResult], Error> {
  let target = result.challengeUrl ?? result.url
  let clear = await_challenge(client, target)?
  if !clear { return Ok([challenge_timeout_index_result(result.url)]) }
  let retried = raw_index_results(client, [result.url])?
  var out: List[model.IndexPageResult] = []
  for second in retried {
    print_notes(second.notes)?
    if second.kind == "challenge" {
      out += [challenge_timeout_index_result(second.url)]
    } else {
      out += [second]
    }
  }
  Ok(out)
}

## Read up to concurrency films in one page.js evaluate call, handling challenges individually.
export proc read_films(client: Client, urls: List[Str], captured_at: Str) -> Result[List[model.FilmPageResult], Error] {
  let raw = raw_film_results(client, urls, captured_at)?
  var results: List[model.FilmPageResult] = []
  for result in raw {
    print_notes(result.notes)?
    if result.kind == "challenge" {
      let resolved = resolve_challenge_film(client, result, captured_at)?
      results += resolved
    } else {
      results += [result]
    }
  }
  Ok(results)
}

## Read up to concurrency release index pages in one page.js evaluate call.
export proc read_index_pages(client: Client, urls: List[Str]) -> Result[List[model.IndexPageResult], Error] {
  let raw = raw_index_results(client, urls)?
  var results: List[model.IndexPageResult] = []
  for result in raw {
    print_notes(result.notes)?
    if result.kind == "challenge" {
      let resolved = resolve_challenge_index(client, result)?
      results += resolved
    } else {
      results += [result]
    }
  }
  Ok(results)
}
