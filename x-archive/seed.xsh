##! Seed the local X self archive from the Helium extension's IndexedDB over CDP.

use backend
use cdp
use collect
use migration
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

proc ensure_extension(browser: cdp.Session, suite: Path) -> Result[Str, Error] {
  let listed = ok(cdp.call(browser, "Extensions.getExtensions")?)?
  let extensions = json.get(listed, ["extensions"], []).require(List[Extension])? ?? []
  let wanted = normalized(suite.display())
  for entry in extensions {
    if entry.enabled and normalized(entry.path) == wanted { return entry.id }
  }
  guard suite.is_dir()? else {
    fail f"The dl extension is not loaded in this browser and {suite.display()} is missing. Run `bootstrap/buildlib-tasks scripts/tasks.xsh run dist` first."
  }
  let loaded = ok(cdp.call(browser, "Extensions.loadUnpacked", {path: wanted})?)?
  let id = json.get(loaded, ["id"], "").require(Str)? ?? ""
  guard id != "" else { fail "CDP loaded the dl extension but returned no extension id." }
  id
}

proc worker_target(endpoint: Str, id: Str) -> Result[cdp.Target?, Error] {
  for _ in range(25) {
    for target in cdp.targets(endpoint)? {
      if target.type == "service_worker" and target.url.starts_with("chrome-extension://" + id + "/") {
        return target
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
  guard let target = worker_target(endpoint, extension_id)? else {
    fail f"The dl extension ({extension_id}) has no running service worker; open it once in this browser."
  }
  let worker = cdp.dial(target.webSocketDebuggerUrl)?
  defer cdp.close(worker)
  let counts = {bookmarks: local_count(dir / "bookmarks.db")?, likes: local_count(dir / "likes.db")?}
  let expression = DUMP_JS + "(" + json.encode({userId: user_id, counts})? + ")"
  let reply = ok(cdp.call(worker, "Runtime.evaluate", {expression: expression, returnByValue: true, awaitPromise: true}, 30000)?)?
  let text = json.get(reply, ["result", "value"], null).require(Str?) ?? null
  guard let content = text else { fail "The dl extension returned no legacy archive dump." }
  json.decode(content)?.require(Dump)
}

## Import legacy bookmarks and likes, loading the local suite if necessary.
export proc seed_from_helium(root: Path, endpoint: Str, user_id: Str, suite: Path? = null, state_dir: Path? = null) -> Result[Report, Error] {
  let metadata = cdp.version(endpoint)?
  let browser_url = json.get(metadata, ["webSocketDebuggerUrl"], "").require(Str)? ?? ""
  guard browser_url != "" else { fail "This browser cannot load the dl extension over CDP." }
  let browser = cdp.dial(browser_url)?
  defer cdp.close(browser)
  let extension_id = ensure_extension(browser, suite ?? (root / "dist/extension-suite"))?
  let dir = state_dir ?? backend.store_path(user_id, "bookmarks")?.parent()
  let dumps = dump_indexeddb(endpoint, extension_id, user_id, dir)?
  let previous = dumps.bookmarks ?? Bookmarks(records: [], folders: [], state: null)
  let favorites = dumps.likes ?? Likes(records: [], state: null)
  let bookmarks = collect.seed_collection(root, dir, migration.Bookmarks, json.encode(previous)?)?
  let likes = collect.seed_collection(root, dir, migration.Likes, json.encode(favorites)?)?
  Report(bookmarks:, likes:)
}
