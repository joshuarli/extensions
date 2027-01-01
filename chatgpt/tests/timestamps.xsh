use listing

const FORMS = [
  "2024",
  "2024-01-01t02:30z",
  "2024-01-01T24:00Z",
  "2024-12-31T24:00",
  "2024-01",
  "2024-01-01",
  "1969-12-31",
  "2024-01-01T00:00:00Z",
  "2024-01-01T00:00:00z",
  "2024-01-01T00:00:00.123456Z",
  "2024-01-01T05:30:00+05:30",
  "2024-01-01T05:30:00+0530",
  "1969-12-31T23:59:59.9999Z",
  "2024-01-01T05:30:00.9999Z",
  "2024-01-01T05:30",
  "2024-01-01T05:30:00",
  "2024-01-01 05:30:00",
  "2024-03-10T02:30:00",
  "2024-11-03T01:30:00",
  "2024-07-01T12:00:00",
]

proc oracle(forms: List[Str], zone: Str, script: Path) -> Result[List[Any], Error] {
  let call = process.command_argv("node", ["node", script.display()], env: {TZ: zone}, stdin: bytes.from_text(json.encode(forms)? + "\n"))
  let got = process.capture(call)?
  guard got.status.ok else { fail got.stderr.decode_lossy() }
  json.decode(got.stdout.decode_lossy())?.require(List[Any])
}

test native_timestamps_match_date_parse_in_utc_and_local_zones { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let script = root / "chatgpt/tests/fixtures/date-parse.mjs"
  let runner = root / "xsh/run"
  let probe = root / "chatgpt/fixtures/timestamp-probe.xsh"
  for zone in ["UTC", "America/New_York"] {
    let expected = oracle(FORMS, zone, script)?
    let call = process.command_argv(runner, [runner.display(), probe.display()], env: {TZ: zone}, stdin: bytes.from_text(json.encode(FORMS)? + "\n"))
    let got = process.capture(call)?
    guard got.status.ok else { fail got.stderr.decode_lossy() }
    let actual = json.decode(got.stdout.decode_lossy())?.require(List[Any])?
    assert actual == expected, f"{zone}: native {json.encode(actual)?} differs from Date.parse {json.encode(expected)?}"
  }
}

test out_of_range_calendar_values_are_refused {
  assert listing.timestamp("2024-02-30") is Err(_)
  assert listing.timestamp("2024-13-01") is Err(_)
  assert listing.timestamp("2024-01-01T25:00:00Z") is Err(_)
  assert listing.timestamp("2024-01-01T00:00:00+24:00") is Err(_)
  assert listing.timestamp("2024-01-01T25:00") is Err(_)
  assert listing.timestamp("not a date") is Err(_)
}
