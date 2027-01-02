##! Seed the local X self archive from the Helium extension's IndexedDB over CDP.

use collect
use migration
use paths
use store

type Bookmarks = {records: List[Any], folders: List[store.Folder], state: collect.ScanState?}
type Likes = {records: List[Any], state: collect.LikesScanState?}
type Dump = {bookmarks: Bookmarks?, likes: Likes?}

## Seeding outcome for bookmarks and likes.
export type Report = {bookmarks: collect.SeedCounts, likes: collect.SeedCounts}

type Extension = {id: Str, path: Str, enabled: Bool}

const DUMP_JS = r"""
(async ({userId, counts}) => {
  const request = (r) => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onupgradeneeded = () => r.transaction.abort();
  });
  const names = new Set((await indexedDB.databases()).map(db => db.name));
  const opened = new Map();
  const out = {bookmarks: null, likes: null};
  try {
    let same = true;
    for (const kind of Object.keys(out)) {
      const name = "x-" + kind + "-" + userId;
      let total = 0;
      if (names.has(name)) {
        const db = await request(indexedDB.open(name));
        opened.set(kind, db);
        total = await request(db.transaction(kind).objectStore(kind).count());
      }
      if (total !== counts[kind]) same = false;
    }
    if (!same) {
      for (const [kind, db] of opened) {
        const read = (name) => db.transaction(name, "readonly").objectStore(name);
        const records = await request(read(kind).getAll());
        const state = db.objectStoreNames.contains("state")
          ? await request(read("state").get("latest")) ?? null : null;
        if (state && !("cursors" in state)) state.cursors = {};
        out[kind] = {records, state};
        if (kind === "bookmarks") out[kind].folders = await request(read("folders").getAll());
      }
    }
    return JSON.stringify(out);
  } finally {
    for (const db of opened.values()) db.close();
  }
})"""

proc ok(reply: Any) -> Result[Map[Any], Error] {
  match reply.require(Map[Any]) {
    Ok(found) => found ?? {}
    Err(e) => Err(e)
  }
}

proc normalized(path_text: Str) -> Str {
  match path.absolute(fp"{path_text}") {
    Ok(found) => found.display()
    Err(_) => path_text
  }
}

proc ensure_extension(browser: Session, suite: Path) -> Result[Str, Error] {
  let listed = ok(call(browser, .ListExtensions)?)?
  let extensions = json.get(listed, ["extensions"], []).require(List[Extension])? ?? []
  let wanted = normalized(suite.display())
  for entry in extensions {
    if entry.enabled and normalized(entry.path) == wanted { return entry.id }
  }
  guard suite.is_dir()? else {
    fail f"The dl extension is not loaded in this browser and {suite.display()} is missing. Run `bootstrap/buildlib-tasks scripts/tasks.xsh run dist` first."
  }
  let loaded = ok(call(browser, .LoadUnpacked, {path: wanted})?)?
  let id = json.get(loaded, ["id"], "").require(Str)? ?? ""
  guard id != "" else { fail "CDP loaded the dl extension but returned no extension id." }
  id
}

proc worker_url(endpoint: Str, id: Str) -> Result[Str?, Error] {
  for _ in range(25) {
    for target in targets(endpoint)? {
      if target.type == "service_worker" and target.url.starts_with("chrome-extension://" + id + "/") {
        return target.webSocketDebuggerUrl
      }
    }
    time.sleep(200ms)
  }
  null
}

proc local_count(file: Path) -> Result[Int, Error] {
  if !file.exists()? { return 0 }
  guard file.is_file()? else { fail "Expected a regular archive database" }
  with db = sqlite.open(file, mode: .ReadOnly, busy_timeout: 5s)? {
    db.query("SELECT count(*) FROM posts")?.rows[0][0].require(Int)?
  }
}

proc dump_indexeddb(endpoint: Str, extension_id: Str, user_id: Str, dir: Path) -> Result[Dump, Error] {
  guard let url = worker_url(endpoint, extension_id)? else {
    fail f"The dl extension ({extension_id}) has no running service worker; open it once in this browser."
  }
  let worker = dial(url)?
  defer close(worker)
  let counts = {bookmarks: local_count(dir / "bookmarks.db")?, likes: local_count(dir / "likes.db")?}
  let expression = DUMP_JS + "(" + json.encode({userId: user_id, counts})? + ")"
  let reply = ok(call(worker, .Evaluate, {expression: expression, returnByValue: true, awaitPromise: true})?)?
  let text = json.get(reply, ["result", "value"], null).require(Str?) ?? null
  guard let content = text else { fail "The dl extension returned no legacy archive dump." }
  json.decode(content)?.require(Dump)
}

## Import legacy bookmarks and likes, loading the local suite if necessary.
export proc seed_from_helium(root: Path, endpoint: Str, user_id: Str, suite: Path? = null, state_dir: Path? = null) -> Result[Report, Error] {
  let metadata = version(endpoint)?
  let browser_url = json.get(metadata, ["webSocketDebuggerUrl"], "").require(Str)? ?? ""
  guard browser_url != "" else { fail "This browser cannot load the dl extension over CDP." }
  let browser = dial(browser_url)?
  defer close(browser)
  let extension_id = ensure_extension(browser, suite ?? (root / "dist/extension-suite"))?
  let dir = state_dir ?? paths.store_path(user_id, "bookmarks")?.parent()
  let dumps = dump_indexeddb(endpoint, extension_id, user_id, dir)?
  let previous = dumps.bookmarks ?? Bookmarks(records: [], folders: [], state: null)
  let favorites = dumps.likes ?? Likes(records: [], state: null)
  let bookmarks = collect.seed_collection(root, dir, migration.Bookmarks, json.encode(previous)?)?
  let likes = collect.seed_collection(root, dir, migration.Likes, json.encode(favorites)?)?
  Report(bookmarks:, likes:)
}

# Shadowdriver drives tabs. Seeding needs the browser and extension service worker.
type Target = {type: Str, url: Str, webSocketDebuggerUrl: Str}
type Session = {socket: TcpConnection}

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

pure low7(value: Int) -> Int { value % 128 }
pure high_bit(value: Int) -> Bool { value >= 128 }

proc http_get(url: Str) -> Result[Str, Error] {
  let response = net.request({method: "GET", url: url, timeout: 5s, redirects: 0, fail_status: true})?
  response.body.utf8()?
}

proc version(endpoint: Str) -> Result[Map[Any], Error] {
  let base = rx"/+$".replace(endpoint, with: "")
  let value = json.decode(http_get(base + "/json/version")?)?
  value.require(Map[Any])?.require(Map[Any])?
}

proc targets(endpoint: Str) -> Result[List[Target], Error] {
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

proc dial(ws_url: Str) -> Result[Session, Error] {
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
  # The browser may send its first frame right behind the headers, and that belongs to the session.
  while !(b"\r\n\r\n" in head) {
    let chunk = socket.recv(1, timeout: 5s)?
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

enum Method: Str {
  ListExtensions = "Extensions.getExtensions",
  LoadUnpacked = "Extensions.loadUnpacked",
  Evaluate = "Runtime.evaluate",
}

proc call(session: Session, method: Method, params: Map[Any] = {}) -> Result[Any, Error] {
  let id = time.now() % 1000000000
  let command = json.encode({id: id, method: method, params: params})?
  frame(session.socket, 1, bytes.from_text(command))?
  let deadline = time.monotonic()? + 30000000000
  while true {
    guard time.monotonic()? < deadline else { fail f"CDP command {method} timed out" }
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

proc close(session: Session) -> Result[Unit, Error] {
  let _ = frame(session.socket, 8, b"")
  let _ = session.socket.close()
  Ok(())
}
