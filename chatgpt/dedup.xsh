##! Rebuild derived ChatGPT indexes from append-only account records.

use canonical
use record

type Ref = {key: Str, hash: Str}
type Counts = {nodes: Int, versions: Int, quarantined: Int}

proc stage(file: Path) -> Result[FsFile, Error] {
  file.write("", mode: 0o600)?
  fs.open_file(file, writable: true)
}

proc line(file: FsFile, value: Any) {
  file.write_at(file.size()?, json.encode(value)? + "\n")
}

proc rebuild(dir: Path, staged: Path) -> Result[Counts, Error] {
  let nodes = stage(staged / "nodes.jsonl")?
  let versions = stage(staged / "versions.jsonl")?
  let quarantine = stage(staged / "quarantine.jsonl")?
  var seen: Map[Bool] = {}
  var count = 0
  var bad = 0
  for raw in (dir / "records.jsonl").lines()? {
    continue when raw == ""
    let saved = record.decode(raw)
    if saved == null {
      line(quarantine, {reason: "decode-failed", line: raw})
      bad += 1
      continue
    }
    let mapping = json.get(saved.record, ["mapping"], null).require(Map[Any])
    if mapping is Err(_) {
      line(quarantine, {reason: "split-failed", line: raw})
      bad += 1
      continue
    }
    let fields = saved.record.require(Map[Any])?
    let items = mapping?
    let refs: List[Ref] = collect {
      for key in items.keys() {
        let node = items[key]
        let hash = bytes.from_text(canonical.encode(node)?).sha256().hex()
        if hash not in seen {
          line(nodes, {hash, node})
          seen[hash] = true
        }
        yield Ref(key:, hash:)
      }
    }
    var extra: Map[Any] = {}
    for key in fields.keys() {
      if key not in ["current_node", "mapping"] { extra[key] = fields[key] }
    }
    var version: Map[Any] = {id: saved.id, recordSha256: saved.digest, createdMs: saved.created_ms, updatedMs: saved.updated_ms, nodes: refs, extra}
    if let Ok(current) = json.get(fields, ["current_node"], null).require(Str) { version["currentNode"] = current }
    line(versions, version)
    count += 1
  }
  nodes.close()
  versions.close()
  quarantine.close()
  Counts(nodes: seen.len(), versions: count, quarantined: bad)
}

proc publish(dir: Path) -> Result[Counts, Error] {
  let temp = fs.temp_sibling(dir / "nodes.jsonl")?
  var result = Counts(nodes: 0, versions: 0, quarantined: 0)
  tempdir staged at temp {
    result = rebuild(dir, staged)?
    for name in ["nodes.jsonl", "versions.jsonl", "quarantine.jsonl"] {
      let target = dir / name
      if name == "quarantine.jsonl" and result.quarantined == 0 {
        if target.exists(follow_symlinks: false)? { target.unlink()? }
      } else {
        (staged / name).rename(to: target, overwrite: true)?
      }
    }
  }
  result
}

## Skip legacy date directories and never rewrite records.jsonl.
export proc run_offline(root: Path) -> Result[Int, Error] {
  var accounts = 0
  var nodes = 0
  var versions = 0
  for dir in root.glob("chatgpt-*")? {
    let name = dir.name()
    continue when !dir.is_dir()? or rx"^chatgpt-\d{4}-\d{2}-\d{2}$".matches(name)
    let source = dir / "records.jsonl"
    continue when !source.exists()?
    guard source.is_file()? else { fail f"Expected a regular file at {source}" }
    let result = publish(dir)?
    print f"{name}: {result.nodes} unique nodes, {result.versions} versions"
    accounts += 1
    nodes += result.nodes
    versions += result.versions
  }
  if accounts == 0 {
    eprint f"No chatgpt-* account archives found under {root}"
    return 1
  }
  print f"Deduped {accounts} account(s): {nodes} unique nodes across {versions} versions."
  0
}
