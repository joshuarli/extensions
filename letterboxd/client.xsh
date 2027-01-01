##! Letterboxd page fetches, batch retries and XSH record validation.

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

## Default timing rules.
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

type PageRequest = {
  op: Str,
  base: Str,
  targets: List[Str],
  capturedAt: Str?,
  rate: Int,
  pause_ms: Int,
  fetch_timeout_ms: Int,
}

type ChallengeRequest = {op: Str, base: Str, url: Str, fetch_timeout_ms: Int}

type BatchItem = {url: Str, kind: Str, error: Str?, challengeUrl: Str?, film: model.FilmMetadata?, page: model.ReleaseIndexPage?}

proc seconds_text(ms: Int) -> Str {
  let whole = ms / 1000
  let rem = ms % 1000
  if rem == 0 { return f"{whole}" }
  var fraction = f"{rem + 1000}"[1..]
  while fraction.ends_with("0") { fraction = fraction.byte_slice(0, fraction.byte_len() - 1) }
  f"{whole}.{fraction}"
}

pure scaled(value: Int, pace: Int) -> Int { value * pace / 100 }

pure operation_timeout(client: Client, count: Int, pause_ms: Int) -> Int {
  client.timing.fetch_timeout_ms * 3 + pause_ms * count + 30000
}

## Open the hidden tab, reach the origin and prepare page.js requests.
export proc connect(run_: control.Run, cdp_url: Str, timing: Timing = DEFAULT_TIMING, pace: Int = 100) -> Result[Client, Error] {
  control.check(run_)?
  let tab = browser.open(run_, browser.driver()?, cdp_url, operations.ORIGIN)?
  let reached = try {
    let _ = browser.navigate(tab, operations.ORIGIN + "/", timing.navigation_timeout_ms)?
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

proc page_request(client: Client, op: Str, urls: List[Str], captured_at: Str?) -> PageRequest {
  PageRequest(
    op:,
    base: client.tab.origin,
    targets: urls,
    capturedAt: captured_at,
    rate: client.timing.rate,
    pause_ms: scaled(client.timing.page_delay_ms, client.pace),
    fetch_timeout_ms: client.timing.fetch_timeout_ms,
  )
}

proc raw_batch(client: Client, op: Str, urls: List[Str], captured_at: Str?) -> Result[List[BatchItem], Error] {
  let request = page_request(client, op, urls, captured_at)
  let timeout = operation_timeout(client, urls.len(), request.pause_ms)
  let found = page.call(client.tab, request, timeout)?
  if op == "films" {
    let parsed = found.require(List[model.FilmPageResult])?
    var items: List[BatchItem] = []
    for result in parsed {
      items += [BatchItem(url: result.url, kind: result.kind, error: result.error, challengeUrl: result.challengeUrl, film: result.film, page: null)]
    }
    return Ok(items)
  }
  let parsed = found.require(List[model.IndexPageResult])?
  var items: List[BatchItem] = []
  for result in parsed {
    items += [BatchItem(url: result.url, kind: result.kind, error: result.error, challengeUrl: result.challengeUrl, film: null, page: result.page)]
  }
  Ok(items)
}

proc challenge_clear(client: Client, url: Str) -> Result[Bool, Error] {
  let request = ChallengeRequest(
    op: "challenge",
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

proc challenge_message() -> Str {
  "Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry."
}

proc failed_item(item: BatchItem, message: Str) -> BatchItem {
  BatchItem(url: item.url, kind: "error", error: message, challengeUrl: null, film: null, page: null)
}

proc item_error(item: BatchItem) -> BatchItem {
  failed_item(item, item.error ?? f"Letterboxd failed to read {item.url}")
}

proc resolve_batch(client: Client, op: Str, urls: List[Str], captured_at: Str?) -> Result[List[BatchItem], Error] {
  var results: List[BatchItem] = []
  for url in urls {
    results += [BatchItem(url: url, kind: "error", error: null, challengeUrl: null, film: null, page: null)]
  }
  var pending: List[Int] = []
  for index in range(urls.len()) { pending += [index] }
  var session_rounds = 0
  var server_rounds = 0
  var challenge_handled = false
  while !pending.is_empty() {
    control.check(client.run_)?
    var pending_urls: List[Str] = []
    for position in pending { pending_urls += [urls[position]] }
    let raw = raw_batch(client, op, pending_urls, captured_at)?
    if raw.len() != pending.len() {
      fail f"Letterboxd page.js returned {raw.len()} results for {pending.len()} requests."
    }
    for index in range(raw.len()) { results[pending[index]] = raw[index] }
    var challenge_positions: List[Int] = []
    var session_positions: List[Int] = []
    var server_positions: List[Int] = []
    for position in pending {
      let item = results[position]
      if item.kind == "ok" or item.kind == "error" { continue }
      if item.kind == "challenge" {
        challenge_positions += [position]
      } else if item.kind == "session" {
        session_positions += [position]
      } else if item.kind == "server" {
        server_positions += [position]
      } else {
        results[position] = failed_item(item, f"Letterboxd returned an unknown page result kind: {item.kind}")
      }
    }
    var next_pending: List[Int] = []
    if !challenge_positions.is_empty() {
      if challenge_handled {
        for position in challenge_positions { results[position] = failed_item(results[position], challenge_message()) }
      } else {
        challenge_handled = true
        let first = results[challenge_positions[0]]
        let target = first.challengeUrl ?? first.url
        let clear = await_challenge(client, target)?
        if clear {
          for position in challenge_positions { next_pending += [position] }
        } else {
          for position in challenge_positions { results[position] = failed_item(results[position], challenge_message()) }
        }
      }
    }
    if !session_positions.is_empty() {
      if session_rounds >= client.timing.recovery.len() {
        for position in session_positions { results[position] = item_error(results[position]) }
      } else {
        let backoff_value = client.timing.recovery[session_rounds]
        control.status_line("Letterboxd session expired; refreshing browser clearance with a real navigation.")?
        let landed = browser.navigate(client.tab, operations.ORIGIN + "/films/", client.timing.navigation_timeout_ms)?
        if landed == "" { fail "Letterboxd session refresh navigation returned no response." }
        control.status_line(f"Waiting {seconds_text(backoff_value)}s for the session to recover before retrying.")?
        control.pause(client.run_, scaled(backoff_value, client.pace))?
        session_rounds += 1
        for position in session_positions { next_pending += [position] }
      }
    }
    if !server_positions.is_empty() {
      if server_rounds >= client.timing.server_retries {
        for position in server_positions { results[position] = item_error(results[position]) }
      } else {
        let backoff_value = client.timing.server_backoff_ms
        control.status_line(f"Letterboxd returned a server error; retrying in {seconds_text(backoff_value)}s.")?
        control.pause(client.run_, scaled(backoff_value, client.pace))?
        server_rounds += 1
        for position in server_positions { next_pending += [position] }
      }
    }
    pending = next_pending
  }
  Ok(results)
}

## Read up to concurrency films in one page.js evaluate call with batch retries.
export proc read_films(client: Client, urls: List[Str], captured_at: Str) -> Result[List[model.FilmPageResult], Error] {
  let items = resolve_batch(client, "films", urls, captured_at)?
  var out: List[model.FilmPageResult] = []
  for item in items {
    if item.kind == "ok" {
      if let film = item.film {
        out += [model.FilmPageResult(url: item.url, kind: "ok", film: film, error: null, challengeUrl: null)]
      } else {
        out += [model.FilmPageResult(url: item.url, kind: "error", film: null, error: f"Letterboxd returned no film record for {item.url}", challengeUrl: null)]
      }
    } else {
      out += [model.FilmPageResult(url: item.url, kind: item.kind, film: null, error: item.error, challengeUrl: item.challengeUrl)]
    }
  }
  Ok(out)
}

## Read watched pages in one page.js evaluate call with batch retries.
export proc read_watched_pages(client: Client, urls: List[Str]) -> Result[List[model.WatchedPageResult], Error] {
  let request = page_request(client, "watched", urls, null)
  let timeout = operation_timeout(client, urls.len(), request.pause_ms)
  let found = page.call(client.tab, request, timeout)?
  let parsed = found.require(List[model.WatchedPageResult])?
  var out: List[model.WatchedPageResult] = []
  for result in parsed {
    if result.kind == "ok" {
      if let page = result.page {
        out += [model.WatchedPageResult(url: result.url, kind: "ok", page: page, error: null, challengeUrl: null)]
      } else {
        out += [model.WatchedPageResult(url: result.url, kind: "error", page: null, error: f"Letterboxd returned no watched record for {result.url}", challengeUrl: null)]
      }
    } else {
      out += [model.WatchedPageResult(url: result.url, kind: result.kind, page: null, error: result.error, challengeUrl: result.challengeUrl)]
    }
  }
  Ok(out)
}

## Read up to concurrency release index pages in one page.js evaluate call with batch retries.
export proc read_index_pages(client: Client, urls: List[Str]) -> Result[List[model.IndexPageResult], Error] {
  let items = resolve_batch(client, "index", urls, null)?
  var out: List[model.IndexPageResult] = []
  for item in items {
    if item.kind == "ok" {
      if let page = item.page {
        out += [model.IndexPageResult(url: item.url, kind: "ok", page: page, error: null, challengeUrl: null)]
      } else {
        out += [model.IndexPageResult(url: item.url, kind: "error", page: null, error: f"Letterboxd returned no release index record for {item.url}", challengeUrl: null)]
      }
    } else {
      out += [model.IndexPageResult(url: item.url, kind: item.kind, page: null, error: item.error, challengeUrl: item.challengeUrl)]
    }
  }
  Ok(out)
}
