use media

test media_planning_and_publication { |ctx|
  let root = test.temp_dir(ctx)?
  let file = root / "media"
  let record: List[Any] = ["file-service://file-img-1", "file-service://猫😀", {asset_pointer: {file_id: "猫😀", filename: "../Réel.mp4"}}, {library_file_id: "libfile_3"}]
  let pointers = media.collect(record)?
  assert [pointer.filename ?? "" for pointer in pointers] == ["file-img-1-aab239af.bin", "libfile_3-1a143604.bin", "Re_el.mp4-a1ccedef.bin"]
  let jobs = media.jobs([{media: [{id: pointer.id, filename: pointer.filename ?? ""} for pointer in pointers]}])?
  assert jobs[2].path == "/backend-api/files/%E7%8C%AB%F0%9F%98%80/download"
  assert media.publish(file, jobs[0].filename, b"abcd", 3)? == media.Oversized
  assert media.publish(file, jobs[0].filename, b"", 0) is Err(_)
  assert media.publish(file, jobs[0].filename, bytes.from_text(json.encode({status: "error", error_code: "missing"})?), 0) is Err(_)
  assert media.publish(file, jobs[0].filename, b"incomplete", 0, length: 100) is Err(_)
  assert media.publish(file, "../outside-12345678.bin", b"abcd", 0) is Err(_)
  assert !file.exists()?
  assert media.publish(file, jobs[0].filename, b"abcd", 4)? == media.Saved
  assert media.publish(file, jobs[0].filename, b"changed", 0)? == media.Existing
  assert (file / jobs[0].filename).read_bytes()? == b"abcd"
  assert media.publish(file, jobs[1].filename, b"unlimited", 0)? == media.Saved
}

test library_attachment_uses_sibling_file_id {
  let record: Map[Any] = {metadata: {attachments: [
    {id: "file_00000000ba0492128c7537666973a579", library_file_id: "libfile_fde3_f-1b7e77a41640819184e0ad34b222c954_c6613e489d2c8191b79f26486c730b26", name: "Pasted markdown(1).md", mime_type: "text/markdown", size: 21845},
    {id: "file_00000000f964920d8233aabf61a52848", library_file_id: "libfile_fde3_f-a6dc5dfc0e348191ab0167aa92a6d162_c6613e489d2c8191b79f26486c730b26", name: "Pasted markdown (2).md", mime_type: "text/markdown", size: 11877},
  ]}}
  let pointers = media.collect(record)?
  assert pointers.len() == 2
  assert pointers[0].id == "file_00000000ba0492128c7537666973a579"
  assert pointers[1].id == "file_00000000f964920d8233aabf61a52848"
  assert (pointers[0].filename ?? "").starts_with("Pasted_markdown_1_"), pointers[0].filename ?? ""
  let entry: Map[Any] = {media: [{id: pointers[0].id, filename: pointers[0].filename ?? ""}, {id: pointers[1].id, filename: pointers[1].filename ?? ""}]}
  let only = media.jobs_for_entry(entry, {})?
  assert only.len() == 2
  assert only[0].path == "/backend-api/files/file_00000000ba0492128c7537666973a579/download"
}
