use store

test append_preserves_complete_and_torn_versions {
  tempdir dir {
    let file = dir / "records.jsonl"
    store.append(file, "first")
    store.append(file, "second")
    assert file.read_text()? == "first\nsecond\n"
    file.write("old\ntorn", mode: 0o600)
    store.append(file, "next")
    assert file.read_text()? == "old\ntorn\nnext\n"
  }
}
