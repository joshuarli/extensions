##! Resolve the CDP endpoint for the resolve command.

## A resolved browser backend.
export type Resolved = {kind: Str, endpoint: Str}

## Whether a CDP endpoint answers its version probe.
export proc answers(cdp_url: Str) -> Result[Bool, Error] {
  match net.request({method: "GET", url: cdp_url + "/json/version", timeout: 2s, fail_status: false}) {
    Ok(response) => response.status >= 200 and response.status < 300
    Err(_) => false
  }
}

## Resolve the CDP endpoint to attach to. Helium is the first-class backend:
## attach to the user-owned browser on its CDP port and never launch or
## terminate it. An explicit --cdp-url or RESOLVE_CDP_URL wins.
export proc resolve(backend: Str?, cdp_url: Str?) -> Result[Resolved, Error] {
  let named = backend ?? e"RESOLVE_BACKEND" ?? "helium"
  if named != "helium" { fail f"Unknown backend \"{named}\" (expected \"helium\")." }
  let explicit = cdp_url ?? e"RESOLVE_CDP_URL" ?? ""
  if explicit != "" { return Resolved(kind: named, endpoint: explicit) }
  Resolved(kind: named, endpoint: "http://127.0.0.1:9222")
}

## Attach only when the endpoint answers; the browser stays user-owned.
## The replay fixtures drive a fixture driver instead of a browser, so the
## probe is skipped when a test scenario is set.
export proc attachable(endpoint: Str) -> Result[Unit, Error] {
  if (e"RESOLVE_TEST_SCENARIO" ?? "") != "" { return Ok(()) }
  guard answers(endpoint)? else {
    fail f"No browser is answering at {endpoint}. Start Helium with CDP enabled (the usr launcher sets --remote-debugging-port=9222), then retry."
  }
  Ok(())
}
