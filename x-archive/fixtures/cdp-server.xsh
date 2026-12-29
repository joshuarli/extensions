# Loopback CDP fixture for local seeding tests. Args: PORT_FILE CONFIG_FILE STOP_FILE.

type Config = {suite: Str, dumps: Map[Any]}

proc read_exact(socket: TcpConnection, size: Int) -> Result[Bytes, Error] {
  var out = b""
  while out.len() < size {
    let chunk = socket.recv(size - out.len(), timeout: 5s)?
    guard chunk != b"" else { fail "fixture socket closed" }
    out = bytes.concat([out, chunk])
  }
  Ok(out)
}

proc read_head(socket: TcpConnection) -> Result[Bytes, Error] {
  var out = b""
  while !(b"\r\n\r\n" in out) {
    let chunk = socket.recv(4096, timeout: 5s)?
    guard chunk != b"" else { fail "fixture socket closed" }
    out = bytes.concat([out, chunk])
  }
  out
}

proc respond(socket: TcpConnection, status: Str, body: Str, upgrade: Str? = null) -> Result[Unit, Error] {
  let extra = if let key = upgrade { "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + key + "\r\n" } else { "" }
  let text = "HTTP/1.1 " + status + "\r\nContent-Type: application/json\r\nContent-Length: " + f"{body.byte_len()}" + "\r\n" + extra + "\r\n" + body
  let _ = socket.send(bytes.from_text(text), timeout: 5s)?
  Ok(())
}

proc send_frame(socket: TcpConnection, payload: Bytes) -> Result[Unit, Error] {
  let size = payload.len()
  guard size > 0 and size < 65536 else { fail "Invalid fixture reply size" }
  let rest = size - 1
  let header = if rest < 126 {
    bytes.from_ints([128, rest])?
  } else {
    bytes.from_ints([128, 126, rest / 256, rest % 256])?
  }
  let start = bytes.from_ints([1, 1, payload.byte_at(0) ?? 0, 137, 0])?
  let _ = socket.send(bytes.concat([start, header, payload.slice(1)]), timeout: 5s)?
  Ok(())
}

proc read_frame(socket: TcpConnection) -> Result[Str, Error] {
  let head = read_exact(socket, 2)?
  let first = head.byte_at(0) ?? 0
  let second = head.byte_at(1) ?? 0
  var size = second % 128
  if size == 126 {
    let ext = read_exact(socket, 2)?
    size = (ext.byte_at(0) ?? 0) * 256 + (ext.byte_at(1) ?? 0)
  } else if size == 127 {
    let ext = read_exact(socket, 8)?
    size = 0
    for i in range(8) { size = size * 256 + (ext.byte_at(i) ?? 0) }
  }
  let key = read_exact(socket, 4)?
  let raw = read_exact(socket, size)?
  var plain: List[Int] = []
  for i in range(size) {
    plain += [(raw.byte_at(i) ?? 0).word_xor(key.byte_at(i % 4) ?? 0)]
  }
  guard first % 128 == 1 else { return "" }
  bytes.from_ints(plain)?.utf8()
}

proc header(headers: List[Any], name: Str) -> Str {
  for entry in headers {
    let row = entry.require(Map[Any]) ?? {}
    if (json.get(row, ["name"], "").require(Str) ?? "").lower() == name {
      return json.get(row, ["value"], "").require(Str) ?? ""
    }
  }
  ""
}

proc handle(socket: TcpConnection, port: Int, config: Config) -> Result[Unit, Error] {
  let raw = read_head(socket)?
  let head = net.parse_request_head(raw)?.require(Map[Any])?.require(Map[Any])? ?? {}
  let target = json.get(head, ["target"], "").require(Str) ?? ""
  let headers = json.get(head, ["headers"], []).require(List[Any])? ?? []
  if target == "/json/version" {
    return respond(socket, "200 OK", json.encode({webSocketDebuggerUrl: f"ws://127.0.0.1:{port}/devtools/browser/test"})?)
  }
  if target == "/json/list" {
    return respond(socket, "200 OK", json.encode([{type: "service_worker", url: "chrome-extension://suite/sw.js", webSocketDebuggerUrl: f"ws://127.0.0.1:{port}/devtools/worker/test"}])?)
  }
  let key = header(headers, "sec-websocket-key")
  let accept = (hash.sha1(bytes.from_text(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))).base64()
  respond(socket, "101 Switching Protocols", "", accept)?
  let command = read_frame(socket)?
  let decoded = json.decode(command) ?? null
  let id = json.get(decoded, ["id"], 0).require(Int)? ?? 0
  let method = json.get(decoded, ["method"], "").require(Str) ?? ""
  var result: Any = {}
  if method == "Extensions.getExtensions" {
    result = {extensions: [{id: "suite", path: config.suite, enabled: true}]}
  } else if method == "Runtime.evaluate" {
    result = {result: {value: json.encode(config.dumps)?}}
  }
  send_frame(socket, bytes.from_text(json.encode({id: id, result: result})?))?
  Ok(())
}

let config_file = fp"{args[1]}"
let config = json.read(config_file)?.require(Config)?
let stop_file = fp"{args[2]}"
let listener = net.listen("127.0.0.1", 0)?
fp"{args[0]}".write(f"127.0.0.1:{listener.port}")
while !(stop_file.exists()?) {
  match listener.accept(timeout: 200ms) {
    Ok(socket) => {
      match handle(socket, listener.port, config) {
        Ok(_) => ()
        Err(e) => eprint $e.message
      }
      let _ = socket.close()
    }
    Err(.Timeout {..}) => ()
    Err(e) => { eprint $e.message; break }
  }
}
