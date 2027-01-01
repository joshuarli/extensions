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

test local_calendar_inputs_and_invalid_numbers_are_preserved {
  let local = "2024-03-10T02:30:00"
  let options = json.decode(archive_command.download([f"--since={local}", "--limit=0x10"])?)?
  assert json.get(options, ["since"])? == local
  assert json.get(options, ["sinceMs"])? == listing.timestamp(local)?
  assert json.get(options, ["limit"])? == "0x10"
}
