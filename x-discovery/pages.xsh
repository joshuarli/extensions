##! Read and compact discovery page blobs using the existing numbered zlib format.

type Page = {number: Int, text: Str}

pure pack(pages: List[Page]) -> Result[Bytes, Error] {
  var parts = [bytes.pack_le(pages.len(), 4)?]
  for page in pages {
    let data = bytes.from_text(page.text)
    parts += [bytes.pack_le(page.number, 4)?, bytes.pack_le(data.len(), 4)?, data]
  }
  compression.compress(bytes.concat(parts), .Zlib)
}

pure unpack(blob: Bytes) -> Result[List[Page], Error] {
  let data = compression.decompress(blob, .Zlib, 268435456)?
  let count = bytes.unpack_le(data, 4)?
  if count > (data.len() - 4) / 8 { fail "Truncated numbered page block" }
  var offset = 4
  let entries: List[Page] = collect {
    for index in range(count) {
      let number = bytes.unpack_le(data[offset..offset + 4], 4)?
      let size = bytes.unpack_le(data[offset + 4..offset + 8], 4)?
      offset += 8
      if offset + size > data.len() { fail "Truncated page in numbered block" }
      yield Page(number:, text: data[offset..offset + size].utf8()?)
      offset += size
    }
  }
  guard offset == data.len() else { fail "Unexpected data after page block" }
  entries
}

pure text(value: Any) -> Result[Str, Error] {
  if let Ok(raw) = value.require(Str) { return raw }
  compression.decompress(value.require(Bytes)?, .Zlib, 268435456)?.utf8()
}

## Read a page from an old text database, an individual zlib blob or a numbered block.
export proc read(db: SqliteDb, run_id: Str, number: Int) -> Result[Any, Error] {
  let rows = db.query("SELECT json FROM raw_pages WHERE run_id=? AND page=?", [run_id, number])?.rows
  if !rows.is_empty() { return json.decode(text(rows[0][0])?)? }
  if db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='raw_page_blocks'")?.rows.is_empty() { return null }
  let blocks = db.query("SELECT block_index FROM raw_page_blocks WHERE run_id=? ORDER BY block_index", [run_id])?.rows
  for row in blocks {
    let result = db.query("SELECT pages FROM raw_page_blocks WHERE run_id=? AND block_index=?", [run_id, row[0].require(Int)?])?.rows
    for page in unpack(result[0][0].require(Bytes)?)? {
      if page.number == number { return json.decode(page.text)? }
    }
  }
  null
}

proc replace(db: SqliteDb, run_id: Str) -> Result[Int, Error] {
  let _ = db.execute("CREATE TABLE IF NOT EXISTS raw_page_blocks (run_id TEXT NOT NULL, block_index INTEGER NOT NULL, pages BLOB NOT NULL, page_count INTEGER NOT NULL, PRIMARY KEY(run_id, block_index))")?
  let ids = db.query("SELECT page FROM raw_pages WHERE run_id=? ORDER BY page", [run_id])?.rows
  if ids.is_empty() { return 0 }
  guard db.query("SELECT 1 FROM raw_page_blocks WHERE run_id=? LIMIT 1", [run_id])?.rows.is_empty() else { fail "Run already has compacted pages." }
  var chunk: List[Page] = []
  var index = 0
  for i in range(ids.len()) {
    let number = ids[i][0].require(Int)?
    let data = db.query("SELECT json FROM raw_pages WHERE run_id=? AND page=?", [run_id, number])?.rows[0][0]
    chunk += [Page(number:, text: text(data)?)]
    if chunk.len() == 32 or i == ids.len() - 1 {
      let blob = pack(chunk)?
      guard unpack(blob)? == chunk else { fail "Page block round-trip verification failed." }
      let _ = db.execute("INSERT INTO raw_page_blocks VALUES (?,?,?,?)", [run_id, index, blob, chunk.len()])?
      chunk = []
      index += 1
    }
  }
  let _ = db.execute("DELETE FROM raw_pages WHERE run_id=?", [run_id])?
  ids.len()
}

## Verify every block in the same transaction that replaces the uncompressed rows.
export proc compact(db: SqliteDb, run_id: Str) -> Result[Int, Error] {
  db.begin(.Immediate)
  let result = replace(db, run_id)
  if result is Err(_) { db.rollback() } else { db.commit() }
  result
}
