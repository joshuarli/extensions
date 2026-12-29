use record

test resume_uses_last_valid_version_and_keeps_torn_lines {
  let first = "{\"format\":\"chatgpt-archive-record\",\"version\":1,\"id\":\"a\",\"title\":\"old\",\"createdMs\":1,\"updatedMs\":2,\"url\":\"u\",\"recordSha256\":\"h\",\"record\":null}"
  let next = "{\"format\":\"chatgpt-archive-record\",\"version\":1,\"id\":\"a\",\"title\":\"new\",\"createdMs\":1,\"updatedMs\":3,\"url\":\"u\",\"recordSha256\":\"h\",\"record\":{}}"
  let scanned = record.scan(f"{first}\n{next}\n{{\"broken\"")
  assert scanned.undecodable == 1
  assert scanned.by_id["a"].title == "new"
  assert scanned.by_id["a"].updated_ms == 3.0
  assert !record.needs_fetch(scanned.by_id["a"], "new", 3.0)
  assert record.needs_fetch(scanned.by_id["a"], "changed", 3.0)
  assert record.needs_fetch(scanned.by_id["a"], "new", 4.0)
  assert record.needs_fetch(null, "new", 3.0)
  assert record.decode("{\"format\":\"chatgpt-archive-record\",\"version\":1,\"id\":\"a\",\"title\":\"x\",\"createdMs\":1,\"updatedMs\":2,\"url\":\"u\",\"recordSha256\":\"h\"}") == null
}
