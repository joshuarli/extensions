use client
use command

proc int_var(name: Str, value: Str, fallback: Int) -> Int {
  if value == "" { return fallback }
  match value.parse_int() {
    Ok(found) => found
    Err(_) => fallback
  }
}

let timing = client.Timing(
  challenge_wait_ms: int_var("challenge_wait", e"RESOLVE_TEST_CHALLENGE_WAIT" ?? "", 300000),
  challenge_poll_ms: int_var("challenge_poll", e"RESOLVE_TEST_CHALLENGE_POLL" ?? "", 1000),
  submit_timeout_ms: int_var("submit_timeout", e"RESOLVE_TEST_SUBMIT_TIMEOUT" ?? "", 60000),
  navigation_timeout_ms: int_var("navigation_timeout", e"RESOLVE_TEST_NAVIGATION_TIMEOUT" ?? "", 30000),
)
let limits = command.Limits(timing:)
exit command.start(args, int_var("pace", e"RESOLVE_TEST_PACE" ?? "", 0), limits)?
