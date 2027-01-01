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

## Binary fetch outcome.
export type BytesResult = {ok: Bool, status: Int, bytes: Bytes?, body: Str}

const FETCH_BYTES = r"""
async () => {
  const input = __INPUT__;
  const url = new URL(input.path, location.origin);
  if (location.origin !== "https://chatgpt.com" || url.origin !== location.origin) {
    return {ok: false, status: 0, bytes: null, body: "Unexpected browser origin"};
  }
  const headers = input.token === null ? {} : {Authorization: "Bearer " + input.token};
  const toBase64 = (bytes) => {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  };
  try {
    const response = await fetch(url, {credentials: "include", headers, redirect: "error", signal: AbortSignal.timeout(30000)});
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = (buf) => new TextDecoder().decode(buf);
    if (!response.ok) return {ok: false, status: response.status, bytes: null, body: text(bytes.slice(0, 200))};
    let signed = null;
    try {
      const value = JSON.parse(text(bytes.slice(0, 2048)));
      if (value !== null && typeof value === "object" && !Array.isArray(value) && value.status === "error" &&
          (typeof value.error_code === "string" || typeof value.error_type === "string")) {
        return {ok: false, status: response.status, bytes: null, body: text(bytes.slice(0, 200))};
      }
      if (value !== null && typeof value === "object" && !Array.isArray(value) && value.status === "success" &&
          typeof value.download_url === "string") signed = value.download_url;
    } catch (_) {}
    if (signed !== null) {
      const signedUrl = new URL(signed);
      if (signedUrl.origin !== location.origin || signedUrl.pathname !== "/backend-api/estuary/content") {
        return {ok: false, status: 0, bytes: null, body: "Unexpected download URL"};
      }
      const follow = await fetch(signedUrl, {credentials: "include", headers, redirect: "error", signal: AbortSignal.timeout(30000)});
      const raw = new Uint8Array(await follow.arrayBuffer());
      if (!follow.ok) return {ok: false, status: follow.status, bytes: null, body: text(raw.slice(0, 200))};
      return {ok: true, status: follow.status, bytes: toBase64(raw), body: ""};
    }
    return {ok: true, status: response.status, bytes: toBase64(bytes), body: ""};
  } catch (error) {
    return {ok: false, status: 0, bytes: null, body: String(error).slice(0, 200)};
  }
}"""

## Fetch binary content from one same-origin path with an optional in-memory token.
export proc fetch_bytes(tab: browser.Tab, path_: Str, token: Str?) -> Result[BytesResult, Error] {
  fail "Invalid ChatGPT request path." if !path_.starts_with("/") or path_.starts_with("//")
  let input = json.encode({path: path_, token: token})?
  let script = FETCH_BYTES.replace("__INPUT__", with: input)
  let raw = browser.call(tab, {op: "evaluate", function: script}, 40000)?
  let ok = json.get(raw, ["ok"], null).require(Bool)?
  let status = json.get(raw, ["status"], null).require(Int)?
  let body = json.get(raw, ["body"], null).require(Str)? ?? ""
  var bytes: Bytes? = null
  match json.get(raw, ["bytes"], null).require(Str) {
    Ok(found) => bytes = found.base64_decode()?
    Err(_) => ()
  }
  BytesResult(ok: ok ?? false, status: status ?? 0, bytes:, body:)
}
