##! Local Chrome DevTools Protocol client over HTTP and RFC 6455 WebSocket.

## A CDP target listed by the browser.
export type Target = {type: Str, url: Str, webSocketDebuggerUrl: Str}
## An open CDP WebSocket.
export type Session = {socket: TcpConnection}

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

pure low7(value: Int) -> Int { value % 128 }
pure high_bit(value: Int) -> Bool { value >= 128 }

proc http_get(url: Str) -> Result[Str, Error] {
  let response = net.request({method: "GET", url: url, timeout: 5s, redirects: 0, fail_status: true})?
  response.body.utf8()?
}

## The browser-level CDP metadata, including its WebSocket debugger URL.
export proc version(endpoint: Str) -> Result[Map[Any], Error] {
  let base = rx"/+$".replace(endpoint, with: "")
  let value = json.decode(http_get(base + "/json/version")?)?
  value.require(Map[Any])?.require(Map[Any])?
}

## The open page, worker and browser targets exposed by the local browser.
export proc targets(endpoint: Str) -> Result[List[Target], Error] {
  let base = rx"/+$".replace(endpoint, with: "")
  let value = json.decode(http_get(base + "/json/list")?)?
  value.require(List[Target])?.require(List[Target])?
}

proc read_exact(socket: TcpConnection, size: Int) -> Result[Bytes, Error] {
  var chunks: List[Bytes] = []
  var remaining = size
  while remaining > 0 {
    let chunk = socket.recv(remaining, timeout: 15s)?
    guard chunk != b"" else { fail "CDP socket closed before the frame finished" }
    chunks += [chunk]
    remaining -= chunk.len()
  }
  Ok(bytes.concat(chunks))
}

proc frame(socket: TcpConnection, opcode: Int, payload: Bytes) -> Result[Unit, Error] {
  var header: List[Int] = [128 + opcode]
  let size = payload.len()
  if size < 126 {
    header += [128 + size]
  } else if size < 65536 {
    header += [128 + 126, size / 256, size % 256]
  } else {
    header += [128 + 127, 0, 0, 0, 0, size / 16777216 % 256, size / 65536 % 256, size / 256 % 256, size % 256]
  }
  let key = random.bytes(4)?
  var masked: List[Int] = []
  for i in range(size) {
    masked += [(payload.byte_at(i) ?? 0).word_xor(key.byte_at(i % 4) ?? 0)]
  }
  let bytes_out = bytes.concat([bytes.from_ints(header)?, key, bytes.from_ints(masked)?])
  let _ = socket.send(bytes_out, timeout: 15s)?
  Ok(())
}

proc read_frame(socket: TcpConnection) -> Result[Bytes, Error] {
  var data: List[Bytes] = []
  while true {
    let head = read_exact(socket, 2)?
    let first = head.byte_at(0) ?? 0
    let second = head.byte_at(1) ?? 0
    let opcode = low7(first)
    guard !high_bit(second) and first.word_and(112) == 0 else { fail "Invalid CDP frame flags" }
    guard opcode in [0, 1, 8, 9, 10] else { fail "Unexpected CDP frame type" }
    if opcode in [0, 1] and (opcode == 1) != data.is_empty() { fail "Invalid CDP frame sequence" }
    var size = low7(second)
    if size == 126 {
      let ext = read_exact(socket, 2)?
      size = (ext.byte_at(0) ?? 0) * 256 + (ext.byte_at(1) ?? 0)
    } else if size == 127 {
      let ext = read_exact(socket, 8)?
      size = 0
      for i in range(8) { size = size * 256 + (ext.byte_at(i) ?? 0) }
    }
    if opcode >= 8 and (!high_bit(first) or size > 125) { fail "Invalid CDP control frame" }
    let payload = read_exact(socket, size)?
    if opcode == 8 { fail "CDP socket closed by the browser" }
    if opcode == 9 { frame(socket, 10, payload)? }
    if opcode == 1 or opcode == 0 { data += [payload] }
    if high_bit(first) and opcode in [0, 1] { return Ok(bytes.concat(data)) }
  }
}

## Open a WebSocket to the given local CDP debugger URL after checking the upgrade handshake.
export proc dial(ws_url: Str) -> Result[Session, Error] {
  let address = net.parse_url(ws_url)?
  guard address.scheme == "ws" else { fail "CDP debugger URL must use ws://" }
  guard let port = address.port else { fail "CDP debugger URL has no port" }
  guard let host_name = address.host else { fail "CDP debugger URL has no host" }
  let socket = net.connect(host_name, port, timeout: 5s)?
  var opened = false
  defer { if !opened { let _ = socket.close() } }
  let key = random.bytes(16)?.base64()
  let host = if port == 80 { host_name } else { f"{host_name}:{port}" }
  let request = "GET " + address.path + " HTTP/1.1\r\nHost: " + host
    + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + key
    + "\r\nSec-WebSocket-Version: 13\r\n\r\n"
  let _ = socket.send(bytes.from_text(request), timeout: 5s)?
  var head = b""
  while !(b"\r\n\r\n" in head) {
    let chunk = socket.recv(4096, timeout: 5s)?
    guard chunk != b"" else { fail "CDP socket closed during the WebSocket upgrade" }
    head = bytes.concat([head, chunk])
  }
  let text = head.utf8()?
  guard text.starts_with("HTTP/1.1 101") else { fail "CDP WebSocket upgrade was refused" }
  let expected = (hash.sha1(bytes.from_text(key + WS_GUID))).base64()
  guard ("Sec-WebSocket-Accept: " + expected) in text or ("sec-websocket-accept: " + expected) in text else {
    fail "CDP WebSocket upgrade returned an invalid accept key"
  }
  opened = true
  Session(socket:)
}

## Send one CDP command and return its result, ignoring unrelated events.
export proc call(session: Session, method: Str, params: Map[Any] = {}, limit_ms: Int = 30000) -> Result[Any, Error] {
  let id = time.now() % 1000000000
  let command = json.encode({id: id, method: method, params: params})?
  frame(session.socket, 1, bytes.from_text(command))?
  let deadline = time.now() + limit_ms * 1000000
  while true {
    guard time.now() < deadline else { fail f"CDP command {method} timed out" }
    let reply = json.decode(read_frame(session.socket)?.utf8()?)?
    if json.get(reply, ["id"], null) == id {
      let failure = json.get(reply, ["error"], null)
      if failure != null {
        let detail = json.get(failure, ["message"], "unknown error").require(Str) ?? "unknown error"
        fail f"CDP {method} failed: {detail}"
      }
      return json.get(reply, ["result"], null)
    }
  }
}

## Close the local CDP WebSocket.
export proc close(session: Session) -> Result[Unit, Error] {
  let _ = frame(session.socket, 8, b"")
  let _ = session.socket.close()
  Ok(())
}
