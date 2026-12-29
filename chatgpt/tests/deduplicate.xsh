use canonical
use dedup

test javascript_key_and_number_order {
  let source = json.decode(r"""{"😀":0.000001,"桜":3.0,"2":"two","10":"ten","":-0.0,"1":1e-7,"a":{"z":1,"b":2}}""")?
  assert canonical.encode(source)? == r"""{"1":1e-7,"2":"two","10":"ten","a":{"b":2,"z":1},"桜":3,"😀":0.000001,"":0}"""
}

test rebuild_and_quarantine { |ctx|
  let root = test.temp_dir(ctx)?
  let account = root / "chatgpt-a"
  account.mkdir()?
  let legacy = root / "chatgpt-2026-11-09"
  legacy.mkdir()?
  (legacy / "records.jsonl").write("ignored")?
  let original = r"""{"format":"chatgpt-archive-record","version":1,"id":"a","title":"old","createdMs":1,"updatedMs":2,"url":"u","recordSha256":"h","record":{"id":"a","current_node":"key","mapping":{"key":{"text":"猫","n":1}}}}"""
  let next = original.replace("old", with: "new")
  let path = account / "records.jsonl"
  let data = original + "\n\n" + next + "\n" + original.replace("mapping", with: "missing") + "\nbroken"
  path.write(data)?
  assert dedup.run_offline(root)? == 0
  assert path.read_text()? == data
  assert !(legacy / "nodes.jsonl").exists()?
  let node = account / "nodes.jsonl"
  let digest = bytes.from_text(r"""{"n":1,"text":"猫"}""").sha256().hex()
  assert node.read_text()?.lines().len() == 1
  assert json.get(json.read(node)?, ["hash"])? == digest
  assert fs.stat(node)?.mode == 0o100600
  let versions = (account / "versions.jsonl").read_text()?.lines()
  assert versions.len() == 2
  assert json.get(json.decode(versions[1])?, ["currentNode"])? == "key"
  let quarantine = account / "quarantine.jsonl"
  let lines = quarantine.read_text()?.lines()
  assert lines.len() == 2
  assert json.get(json.decode(lines[0])?, ["reason"])? == "split-failed"
  assert json.get(json.decode(lines[1])?, ["reason"])? == "decode-failed"
  path.write(original)?
  assert dedup.run_offline(root)? == 0
  assert !quarantine.exists()?
}
