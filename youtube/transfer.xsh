##! Download a media stream in resumable pieces.

use formats

## YouTube refused an address that a new player session may replace.
export error Transfer = Refused
type Header = {name: Str, value: Str}
# YouTube slows a request for more than about 10 MB.
const PIECE = 10000000

## Only public HTTPS addresses on YouTube's media servers can be fetched.
export pure media_url(value: Str) -> Bool {
  let url = net.parse_url(value) ?? { |_| return false }
  url.scheme == "https" and url.username == "" and url.password == "" and url.port == null and (url.host ?? "").ends_with(".googlevideo.com")
}

proc piece(url: Str, first: Int, last: Int) -> Result[Bytes, Error] {
  let response = net.request({method: "GET", url, headers: [Header(name: "Range", value: f"bytes={first}-{last}")], timeout: 180s, connect_timeout: 15s, body_idle_timeout: 30s, max_body_bytes: PIECE, redirects: 5})?
  fail "YouTube redirected the download to another site." unless media_url(response.effective_url)
  return Err(Transfer.Refused("YouTube's media server refused the address.")) when response.status == 403
  fail f"YouTube's media server answered HTTP {response.status}." if response.status != 206
  fail "YouTube's media server sent an incomplete piece." if response.body.len() != last - first + 1
  response.body
}

proc progress(label: Str, done: Int, size: Int, end: Str) -> Result[Unit, Error] {
  return Ok(()) unless unix.isatty(2)
  io.write_stderr(f"\r{label}: {done * 100 / size}% of {size / 1000000}.{size / 100000 % 10} MB{end}")
  io.flush_stderr()
}

## Download a stream into a folder, continuing a partial file, and return its path.
export proc save(source: formats.Format, folder: Path, label: Str) -> Result[Path, Error] {
  let url = source.url ?? ""
  guard media_url(url) else { fail "YouTube gave an invalid media address." }
  let size = (source.contentLength ?? "").parse_int()?
  fail "YouTube gave an empty media stream." if size < 1
  # The tag and revision identify the bytes, so a partial file is only continued with the same stream.
  let revision = rx"[^0-9]".replace(source.lastModified ?? "0", with: "")
  let language = rx"[^A-Za-z0-9-]".replace(formats.language(source) ?? "", with: "")
  let path_ = folder / f"{source.itag}-{revision}-{size}{language}.part"
  let file = fs.open_file(path_, create: true)?
  var done = file.size()?
  if done > size { file.resize(0); done = 0 }
  while done < size {
    progress(label, done, size, "")
    let last = if done + PIECE < size { done + PIECE - 1 } else { size - 1 }
    let data = retry [1s, 4s] on (NetError.Connect {..} | NetError.ConnectTimeout {..} | NetError.Timeout {..} | NetError.EmptyReply {..} | NetError.Io {..}) { piece(url, done, last)? }?
    file.write_at(done, data)
    done += data.len()
  }
  progress(label, size, size, "\n")
  path_
}
