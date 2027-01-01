use command as archive_command
use listing

test native_download_bounds_and_record_limit {
  let flags = ["--since=1969-12-31T23:59:59.9999Z", "--until=2024-01-01T05:30:00+05:30", "--limit=1e2"]
  let options = json.decode(archive_command.download(flags)?)?
  assert json.get(options, ["since"])? == "1969-12-31T23:59:59.9999Z"
  assert json.get(options, ["sinceMs"])? == -1
  assert json.get(options, ["untilMs"])? == 1704067200000
  assert json.get(options, ["limit"])? == 100
  let calendar = json.decode(archive_command.download(["--since=1970-01-01", "--limit=003"])?)?
  assert json.get(calendar, ["sinceMs"])? == 0
  assert json.get(calendar, ["limit"])? == 3
}

test invalid_decimal_limits_keep_the_original_spelling {
  let options = json.decode(archive_command.download(["--limit=1.50", "--until=2024-01-01"])?)?
  assert json.get(options, ["kind"])? == "value-error"
  assert json.get(options, ["message"])? == "--limit must be a positive integer, got \"1.50\"."
  assert json.get(options, ["untilMs"])? == 1704067200000
}

test conversation_id_accepts_urls_and_bare_ids {
  assert archive_command.conversation_id("https://chatgpt.com/c/6b37b4c4-640c-83ea-b61f-9ab56e332f0d") == "6b37b4c4-640c-83ea-b61f-9ab56e332f0d"
  assert archive_command.conversation_id("https://chatgpt.com/c/abc/") == "abc"
  assert archive_command.conversation_id("https://chatgpt.com/g/g-1/c/abc?x=1#y") == "abc"
  assert archive_command.conversation_id("abc-123_") == "abc-123_"
  assert archive_command.conversation_id("https://chatgpt.com/c/a%20b") == "a b"
  assert archive_command.conversation_id("https://chatgpt.com/c/a%2Fb") == null
  assert archive_command.conversation_id("https://chatgpt.com/c/") == null
  assert archive_command.conversation_id("http://chatgpt.com/c/abc") == null
  assert archive_command.conversation_id("https://example.com/c/abc") == null
  assert archive_command.conversation_id("https://chatgpt.com/abc") == null
  assert archive_command.conversation_id("not a url") == null
}

test download_target_keeps_options {
  let options = json.decode(archive_command.download(["https://chatgpt.com/c/c1", "--no-media"])?)?
  assert json.get(options, ["kind"])? == "download"
  assert json.get(options, ["target"])? == "c1"
  assert json.get(options, ["noMedia"])? == true
  let bare = json.decode(archive_command.download(["c1"])?)?
  assert json.get(bare, ["target"])? == "c1"
  let bad = json.decode(archive_command.download(["https://example.com/c/c1"])?)?
  assert json.get(bad, ["kind"])? == "usage"
  assert archive_command.download(["c1", "c2"]) is Err(_)
}

test local_calendar_inputs_and_invalid_numbers_are_preserved {
  let local = "2024-03-10T02:30:00"
  let options = json.decode(archive_command.download([f"--since={local}", "--limit=0x10"])?)?
  assert json.get(options, ["since"])? == local
  assert json.get(options, ["sinceMs"])? == listing.timestamp(local)?
  assert json.get(options, ["limit"])? == "0x10"
}
