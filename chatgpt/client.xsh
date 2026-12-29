##! Authenticate and retry requests through a Shadowdriver tab.

use browser
use request
use session

## A response together with the current browser session.
export type Reply = {response: request.Response, session: session.Session}
## A failed or unauthorized request.
export error Failure = Auth | RateLimit | Transport | Shape

proc fetch_with_retry(tab: browser.Tab, path_: Str, token: Str?) -> Result[request.Response, Error] {
  for attempt in range(5) {
    let outcome = request.fetch(tab, path_, token)
    if let Ok(response) = outcome {
      if response.status != 0 and response.status != 429 and response.status < 500 { return response }
      if attempt == 4 {
        if response.status == 429 { return Err(Failure.RateLimit("ChatGPT rate limit persisted after retries.")) }
        return Err(Failure.Transport("ChatGPT request failed after retries."))
      }
    } else if attempt == 4 { return Err(Failure.Transport("ChatGPT request failed after retries.")) }
    time.sleep(time.millis([1000, 2000, 4000, 8000][attempt]))
  }
  Err(Failure.Transport("ChatGPT request failed after retries."))
}

## Read and validate a session against the expected account.
export proc connect(tab: browser.Tab, expected: Str?) -> Result[session.Session, Error] {
  let response = fetch_with_retry(tab, "/api/auth/session", null)?
  if response.status == 401 or response.status == 403 { return Err(Failure.Auth("Not signed in to ChatGPT.")) }
  if response.status < 200 or response.status >= 300 { return Err(Failure.Transport("ChatGPT session request failed.")) }
  let body = json.decode(response.body)
  if body is Err(_) { return Err(Failure.Shape("ChatGPT session response changed shape.")) }
  session.admit(body?, expected)?
}

## Fetch with one session refresh on authorization failure.
export proc get(tab: browser.Tab, current: session.Session, path_: Str) -> Result[Reply, Error] {
  var active = current
  var response = fetch_with_retry(tab, path_, active.token)?
  if response.status == 401 or response.status == 403 {
    active = connect(tab, current.account_id)?
    response = fetch_with_retry(tab, path_, active.token)?
    if response.status == 401 or response.status == 403 { return Err(Failure.Auth("ChatGPT rejected the refreshed session.")) }
  }
  if response.status < 200 or response.status >= 300 { return Err(Failure.Transport("ChatGPT request failed.")) }
  Reply(response:, session: active)
}

## A downloaded body together with the current browser session.
export type BytesReply = {bytes: Bytes, session: session.Session}

pure detail(body: Str) -> Str {
  let clean = rx"\s+".replace(body, with: " ").trim()
  if clean == "" { "." } else { ": " + clean }
}

## Download bytes with one session refresh on authorization failure.
export proc get_bytes(tab: browser.Tab, current: session.Session, path_: Str) -> Result[BytesReply, Error] {
  var active = current
  var result = request.fetch_bytes(tab, path_, active.token)?
  if !result.ok and result.status in [401, 403] {
    active = connect(tab, active.account_id)?
    result = request.fetch_bytes(tab, path_, active.token)?
  }
  if !result.ok {
    return Err(Failure.Transport(f"ChatGPT media request {path_} failed (HTTP {result.status}){detail(result.body)}"))
  }
  guard let bytes = result.bytes else { return Err(Failure.Transport(f"ChatGPT media request {path_} failed (HTTP {result.status}){detail(result.body)}")) }
  BytesReply(bytes:, session: active)
}
