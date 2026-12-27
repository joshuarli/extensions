use client
use command

proc int_var(name: Str, value: Str, fallback: Int) -> Int {
  if value == "" { return fallback }
  match value.parse_int() {
    Ok(found) => found
    Err(_) => fallback
  }
}

proc recovery() -> List[Int] {
  let raw = e"LETTERBOXD_TEST_RECOVERY" ?? ""
  if raw == "" { return [20000, 60000] }
  var out: List[Int] = []
  for part in raw.split(",") {
    match part.trim().parse_int() {
      Ok(found) => out += [found]
      Err(_) => ()
    }
  }
  out
}

let timing = client.Timing(
  recovery: recovery(),
  server_retries: int_var("server_retries", e"LETTERBOXD_TEST_SERVER_RETRIES" ?? "", 2),
  server_backoff_ms: int_var("server_backoff", e"LETTERBOXD_TEST_SERVER_BACKOFF" ?? "", 5000),
  challenge_wait_ms: int_var("challenge_wait", e"LETTERBOXD_TEST_CHALLENGE_WAIT" ?? "", 300000),
  challenge_poll_ms: int_var("challenge_poll", e"LETTERBOXD_TEST_CHALLENGE_POLL" ?? "", 1000),
  fetch_timeout_ms: int_var("fetch_timeout", e"LETTERBOXD_TEST_FETCH_TIMEOUT" ?? "", 30000),
  navigation_timeout_ms: int_var("navigation_timeout", e"LETTERBOXD_TEST_NAVIGATION_TIMEOUT" ?? "", 30000),
  page_delay_ms: 250,
  film_concurrency: 4,
  rate: 0,
)
let limits = command.Limits(
  write_batch: int_var("batch", e"LETTERBOXD_TEST_BATCH" ?? "", 500),
  rotation: int_var("rotation", e"LETTERBOXD_TEST_ROTATION" ?? "", 15000),
  timing:,
  launch_timeout_ms: 30000,
)
exit command.start(args, int_var("pace", e"LETTERBOXD_TEST_PACE" ?? "", 0), limits)?
