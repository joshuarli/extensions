use support

## The example ad link used only by replay tests; it is a placeholder,
## never a live destination, and never the user's real target.
const LINK = "https://speedy-links.example/s?abc123"
const RESULT = "https://example.com/destination"

test resolved_submission_prints_the_result_once { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "resolved", RESULT)?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 0, ran.err
  assert ran.out == RESULT + "\n", ran.out
  assert ran.err == "", ran.err
  let lines = support.request_lines(scenario)?
  assert "navigate https://bypass.vip/" in lines
  assert "evaluate submit" in lines
  assert f"link \"{LINK}\"" in lines.join("\n")
}

test error_submission_reports_the_page_message { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "error", null, "Unsupported link.")?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 1, ran.out
  assert "Unsupported link." in ran.err, ran.err
  assert ran.out == ""
  let lines = support.request_lines(scenario)?
  assert "reveal" not in lines
}

test an_open_check_reveals_the_tab_and_resumes_once_completed { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "check", RESULT)?
  let script = r"""xsh=$1
knobs=$2
shift 2
scenario=$RESOLVE_TEST_SCENARIO
"$xsh" "$knobs" "$@" &
pid=$!
i=0
while [ "$i" -lt 200 ]; do
  if grep -q "^reveal" "$scenario/requests" 2>/dev/null; then break; fi
  sleep 0.1
  i=$((i+1))
done
touch "$scenario/clear"
wait "$pid"
"""
  let ran = support.run_with_human(ctx, scenario, [LINK], script, {RESOLVE_TEST_RESULT_WAIT: "30000"})?
  assert ran.code == 0, ran.err
  assert ran.out == RESULT + "\n", ran.out
  assert ran.err.trim() == "Bypass.vip needs an hCaptcha check. Complete it in the browser tab that just opened.", ran.err
  let lines = support.request_lines(scenario)?
  assert (lines |> where . == "reveal" |> count()) == 1
  assert (lines |> where . == "evaluate submit" |> count()) == 1
}

test a_stop_signal_during_a_check_ends_the_run_by_that_signal { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "check")?
  let script = r"""xsh=$1
knobs=$2
shift 2
scenario=$RESOLVE_TEST_SCENARIO
"$xsh" "$knobs" "$@" &
pid=$!
i=0
while [ "$i" -lt 200 ]; do
  if grep -q "^reveal" "$scenario/requests" 2>/dev/null; then break; fi
  sleep 0.1
  i=$((i+1))
done
kill -INT "$pid"
wait "$pid"
"""
  let ran = support.run_with_human(ctx, scenario, [LINK], script, {RESOLVE_TEST_RESULT_WAIT: "30000"})?
  assert "reveal" in support.request_lines(scenario)?
  assert ran.code == 130, ran.err
  assert ran.out == ""
  assert "Interrupted." in ran.err, ran.err
}

test an_unfinished_check_times_out_without_resubmitting { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "check")?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 1, ran.out
  assert "The hCaptcha check was not completed within 0.2s." in ran.err, ran.err
  assert ran.out == ""
  let lines = support.request_lines(scenario)?
  assert (lines |> where . == "reveal" |> count()) == 1
  assert (lines |> where . == "evaluate submit" |> count()) == 1
}

test a_silent_page_times_out_without_asking_for_a_person { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "waiting")?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 1, ran.out
  assert "Bypass.vip gave no result within 0.2s." in ran.err, ran.err
  assert "reveal" not in support.request_lines(scenario)?
}

test a_form_that_cannot_be_submitted_fails_at_once { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "waiting")?
  (scenario / "refusal").write("Bypass.vip form not found.")?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 1, ran.out
  assert ran.err.trim() == "Bypass.vip form not found.", ran.err
  assert "evaluate poll" not in support.request_lines(scenario)?
}

test input_link_is_never_echoed_on_stderr { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "resolved", RESULT)?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 0, ran.err
  assert LINK not in ran.err
}
