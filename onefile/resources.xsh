##! Copy page resources without granting a page access to other local origins.

## Bounded response bytes and inferred content type.
export type Asset = {data: Bytes, mime: Str}
## An archived response or its missing-resource diagnostic.
export type Copy = {asset: Asset?, reason: Str}

const EXT: Map[Str] = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif", "image/x-icon": "ico", "image/bmp": "bmp", "font/woff2": "woff2", "font/woff": "woff", "font/ttf": "ttf", "font/otf": "otf", "text/css": "css"}

pure suffix(url: Str) -> Result[Str, Error] {
  let path = net.parse_url(url)?.path.lower()
  let found = rx"\.([a-z0-9]{1,8})$".captures(path)
  if found.is_empty() { "bin" } else { found[1] }
}

## Derive a stable archive member from the capture index.
export pure name(index: Int, url: Str, mime: Str) -> Result[Str, Error] {
  let ext = EXT.get(mime.lower()) ?? suffix(url)?
  f"resources/{index}.{ext}"
}

pure mime_type(url: Str, header: Str) -> Result[Str, Error] {
  let found = rx"[^/]+/[^;]+".find(header)
  return found[0].text.trim().lower() if !found.is_empty()
  let ext = suffix(url)?
  return "image/jpeg" if ext == "jpeg"
  for key in EXT.keys() {
    return key if EXT[key] == ext and ext != "bmp"
  }
  "application/octet-stream"
}

pure private_ip(a: Int, b: Int) -> Bool {
  a in [0, 10, 127] or (a == 169 and b == 254) or (a == 172 and b >= 16 and b <= 31) or (a == 192 and b == 168) or (a == 100 and b >= 64 and b <= 127)
}

pure local(hostname: Str) -> Bool {
  let host = rx"\.$".replace(hostname, with: "")
  if host.starts_with("[") {
    let ip = host[1..host.count_chars() - 1]
    if ip.starts_with("::ffff:") {
      var high = 0
      for digit in ip[7..].split(":")[0] {
        high = high * 16 + ("0123456789abcdef".find(digit) ?? 0)
      }
      return private_ip(high / 256, high % 256)
    }
    return (ip.starts_with("::") and ip[2..].split(":").len() <= 2) or rx"^(fc|fd|fe[89a-f])".matches(ip)
  }
  if rx"^\d+\.\d+\.\d+\.\d+$".matches(host) {
    let parts = host.split(".")
    return private_ip(parts[0].parse_int() ?? 0, parts[1].parse_int() ?? 0)
  }
  !("." in host) or host.ends_with(".localhost") or host.ends_with(".local") or host.ends_with(".home.arpa")
}

## Check every hop against the browser's observed origin, never a payload field.
export pure admit(address: Str, origin: Str?) -> Result[Str, Error] {
  let url = net.parse_url(address)?
  guard url.scheme in ["http", "https"] else { fail "Only HTTP(S) resources can be copied." }
  guard url.username == "" and url.password == "" else { fail "Resource credentials refused." }
  if local(url.host ?? "") and url.origin != origin { fail f"Cross-origin local resource refused: {url.href}" }
  url.href
}

type Job = {id: Int, url: Str, hops: Int, deadline: Int}

type Header = {name: Str, value: Str}

pure header(headers: List[Header], key: Str) -> Str {
  for item in headers {
    return item.value if item.name.lower() == key
  }
  ""
}

proc remaining(deadline: Int) -> Int {
  let left = deadline - time.now()
  if left > 0 { left } else { 1 }
}

## Results stay in capture order even when redirects and retries finish later.
export proc fetch(urls: List[Str], origin: Str?) -> Result[List[Copy], Error] {
  var results: Map[Copy] = {}
  var again = [i for i in range(urls.len())]
  for attempt in [0, 1] {
    break when again.is_empty()
    if attempt == 1 { time.sleep(500ms) }
    var jobs: List[Job] = []
    for id in again {
      match admit(urls[id], origin) {
        Ok(url) => jobs += [Job(id:, url:, hops: 0, deadline: time.now() + 10000)]
        Err(e) => results[f"{id}"] = Copy(asset: null, reason: e.message)
      }
    }
    again = []
    while !jobs.is_empty() {
      let pending = jobs
      jobs = []
      let requests = [{method: "GET", url: job.url, redirects: 0, redirect_limit: "return", timeout: time.millis(remaining(job.deadline)), fail_status: false, max_body_bytes: 5000000, truncate_body: true} for job in pending]
      let replies = net.request_many({requests: requests, concurrency: 6, pool: "onefile"})?
      for i in range(pending.len()) {
        let job = pending[i]
        let id = job.id
        let key = f"{id}"
        let url = urls[id]
        let reply = replies[i]
        if let Err(e) = reply {
          results[key] = Copy(asset: null, reason: f"Could not fetch {url}: {e.message}")
          again += [id]
          continue
        }
        let response = reply?
        let status = response.status
        if status in [301, 302, 303, 307, 308] {
          let location = header(response.headers, "location")
          if location == "" or job.hops >= 5 or time.now() >= job.deadline {
            results[key] = Copy(asset: null, reason: "Invalid or excessive resource redirects.")
            continue
          }
          let next = try { admit(net.parse_url(location, job.url)?.href, origin)? }
          match next {
            Ok(target) => jobs += [Job(id:, url: target, hops: job.hops + 1, deadline: job.deadline)]
            Err(e) => results[key] = Copy(asset: null, reason: e.message)
          }
        } else if status < 200 or status >= 300 {
          results[key] = Copy(asset: null, reason: f"HTTP {status} for {url}.")
          again += [id]
        } else if response.truncated {
          results[key] = Copy(asset: null, reason: f"{url} exceeds the resource cap.")
        } else {
          let mime = mime_type(url, header(response.headers, "content-type"))?
          results[key] = Copy(asset: Asset(data: response.body, mime:), reason: "")
        }
      }
    }
  }
  [results[f"{i}"] for i in range(urls.len())]
}
