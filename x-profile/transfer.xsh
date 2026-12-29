##! Stream public X media to disk without account headers.

const HEADERS = [
  {name: "User-Agent", value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"},
  {name: "Referer", value: "https://x.com/"},
]
const ATTEMPTS = 3
const SMALLEST = 512
type Header = {name: Str, value: Str}
## Profile and collection exports retain different redirect limits and error text.
export enum Source { Profile, Collection }
## One public URL and its destination.
export type Task = {name: Str, filename: Str, url: Str, folder: Path, limit: Int, source: Source}
## Outcome of a transfer after retries.
export type Got = {name: Str, status: Str, bytes: Int?, sha256: Str?, error: Str?}

# X serves PNG, WebP and GIF pictures under their own format only.
pure address(url: Str) -> Str {
  let found = rx"^(https://pbs\.twimg\.com/media/[^?]+)\.(png|webp|gif)\?format=jpg(&name=orig)?$".captures(url)
  if found.len() > 2 { f"{found[1]}.{found[2]}?format={found[2]}&name=orig" } else { url }
}

pure header(headers: List[Header], name: Str) -> Str? {
  for entry in headers { return entry.value if entry.name.lower() == name }
  null
}

proc fetch(task: Task, staged: Path) -> Result[Got, Error] {
  let name = task.name
  let response = net.open({method: "GET", url: address(task.url), headers: HEADERS, timeout: 120s, redirects: if task.source == Profile { 3 } else { 20 }})?
  fail f"HTTP {response.status}" if response.status != 200
  let content_type = header(response.headers, "content-type") ?? ""
  let kind = content_type.split(";")[0].trim().lower()
  if kind.starts_with("text/") or kind in ["application/json", "application/xml"] {
    let description = if task.source == Profile { kind } else { content_type }
    fail f"error page served as {description}"
  }
  let declared = (header(response.headers, "content-length") ?? "").parse_int() ?? 0
  return Got(name:, status: "skipped", bytes: declared, sha256: null, error: null) if task.limit > 0 and declared > task.limit
  let file = fs.open_file(staged, create: true, exclusive: true)?
  var size = 0
  while true {
    let chunk = response.read(65536)?
    break when chunk == null
    return Got(name:, status: "skipped", bytes: size, sha256: null, error: null) if task.limit > 0 and size + chunk.len() > task.limit
    file.write_at(size, chunk)
    size += chunk.len()
  }
  fail f"the body ended after {size} of {declared} bytes" if declared > 0 and size != declared
  fail f"suspiciously small body ({size} bytes)" if size < SMALLEST
  file.sync(.Barrier)
  let sha256 = hash.digest_file(staged, "sha256")?.hex()
  staged.rename(to: task.folder / task.filename, overwrite: true)
  Got(name:, status: "downloaded", bytes: size, sha256:, error: null)
}

## Retry failed transfers and publish only complete files.
export proc save(task: Task) -> Result[Got, Error] {
  var problem = ""
  for _ in range(ATTEMPTS) {
    let staged = fs.temp_sibling(task.folder / task.filename)?
    let got = fetch(task, staged)
    if staged.exists() { staged.remove() }
    match got {
      Ok(found) => return found
      Err(e) => problem = e.message
    }
  }
  Got(name: task.name, status: "failed", bytes: null, sha256: null, error: if problem.count_chars() > 160 { problem[..160] } else { problem })
}
