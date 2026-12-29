use media

test media_planning_and_publication { |ctx|
  let root = test.temp_dir(ctx)?
  let path = root / "records.jsonl"
  let file = root / "media"
  let record: List[Any] = ["file-service://file-img-1", "file-service://猫😀", {asset_pointer: {file_id: "猫😀", filename: "../Réel.mp4"}}, {library_file_id: "libfile_3"}]
  let line = json.encode({format: "chatgpt-archive-record", version: 1, id: "a", title: "chat", createdMs: 0, updatedMs: 1, url: "u", recordSha256: "digest", record})?
  path.write(line + "\nbroken\n" + line.replace("Réel", with: "new"))?
  let jobs = media.jobs(path)?
  assert [job.filename for job in jobs] == ["file-img-1-aab239af.bin", "libfile_3-1a143604.bin", "Re_el.mp4-a1ccedef.bin"]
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
