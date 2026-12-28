##! Fetch JSON through the signed-in ChatGPT page.

use browser

## HTTP status and parsed response body.
export type Response = {status: Int, body: Str}

const FETCH = r"""
async () => {
  const input = __INPUT__;
  const url = new URL(input.path, location.origin);
  if (location.origin !== "https://chatgpt.com" || url.origin !== location.origin) {
    return {status: 0, body: "Unexpected browser origin"};
  }
  const headers = input.token === null ? {} : {Authorization: "Bearer " + input.token};
  try {
    const response = await fetch(url, {credentials: "include", headers, redirect: "error", signal: AbortSignal.timeout(30000)});
    return {status: response.status, body: await response.text()};
  } catch (_) {
    return {status: 0, body: "Request failed"};
  }
}
"""

## Fetch one same-origin path with an optional in-memory token.
export proc fetch(tab: browser.Tab, path_: Str, token: Str?) -> Result[Response, Error] {
  fail "Invalid ChatGPT request path." if !path_.starts_with("/") or path_.starts_with("//")
  let input = json.encode({path: path_, token: token})?
  let script = FETCH.replace("__INPUT__", with: input)
  let raw = browser.call(tab, {op: "evaluate", function: script}, 40000)?
  let status = json.get(raw, ["status"], null).require(Int)?
  let body = json.get(raw, ["body"], null).require(Str)?
  Response(status:, body:)
}
