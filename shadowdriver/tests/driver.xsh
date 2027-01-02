use shadowdriver

proc script(dir: Path, name: Str, body: Str) -> Result[Path, Error] {
  let file = dir / name
  file.write("#!/bin/sh\n" + body, mode: 0o755)
  file
}

proc message(outcome: Result[Any, Error]) -> Str {
  match outcome {
    Ok(_) => "ok"
    Err(shadowdriver.Failure.Driver {message}) => "driver: " + message
    Err(shadowdriver.Failure.Refused {message}) => "refused: " + message
    Err(shadowdriver.Failure.Silent {message}) => "silent: " + message
    Err(e) => "other: " + e.message
  }
}

test passes_endpoint_on_stdin_and_sorts_replies {
  tempdir dir {
    let driver = script(dir, "driver", r"""printf '%s\n' "$@" > "$0.args"
IFS= read -r endpoint; printf '%s\n' "$endpoint" > "$0.endpoint"; echo ready
IFS= read -r command; printf '%s\n' "$command" > "$0.command"; echo '{"ok":true,"value":null}'
IFS= read -r command; echo '{"ok":false,"error":"no such path"}'
IFS= read -r command; echo '{"ok":false,"error":"late","timed_out":true}'
IFS= read -r command
""")?
    let pending = shadowdriver.start(driver, "http://127.0.0.1:1/secret", ["https://a.example", "https://b.example"])?
    let handle = pending.handle
    defer { let _ = shadowdriver.close(handle) }
    let _ = shadowdriver.answer(pending)?
    assert (dir / "driver.args").read_text()? == "-\nhttps://a.example\nhttps://b.example\n"
    assert (dir / "driver.endpoint").read_text()? == "http://127.0.0.1:1/secret\n"
    assert shadowdriver.answer(shadowdriver.send(handle, {op: "hide"}, 1500)?)? == null
    assert json.decode((dir / "driver.command").read_text()?)? == {op: "hide", timeout_ms: 1500}
    assert message(shadowdriver.answer(shadowdriver.send(handle, {op: "hide"}, 1500)?)) == "refused: The browser failed: no such path"
    assert message(shadowdriver.answer(shadowdriver.send(handle, {op: "hide"}, 1500)?)) == "silent: The browser failed: late"
    assert message(shadowdriver.answer(shadowdriver.send(handle, {op: "hide"}, 1500)?)) == "driver: The browser driver closed."
  }
}

test reports_why_a_tab_did_not_open {
  tempdir dir {
    let driver = script(dir, "driver", "IFS= read -r endpoint\necho 'attach timed out' >&2\nexit 1\n")?
    let pending = shadowdriver.start(driver, "fixture", ["https://a.example"])?
    assert message(shadowdriver.answer(pending)) == "driver: Could not open a browser tab: attach timed out"
    pending.handle.cancel()
    assert shadowdriver.start(driver, "two\nlines", ["https://a.example"]) is Err(_)
  }
}

test a_visible_tab_is_asked_for_after_the_first_origin {
  tempdir dir {
    let driver = script(dir, "driver", r"""printf '%s\n' "$@" > "$0.args"
IFS= read -r endpoint; echo ready
IFS= read -r command
""")?
    let pending = shadowdriver.start(driver, "fixture", ["https://a.example", "https://b.example"], visible: true)?
    defer { let _ = shadowdriver.close(pending.handle) }
    let _ = shadowdriver.answer(pending)?
    assert (dir / "driver.args").read_text()? == "-\nhttps://a.example\n--visible\nhttps://b.example\n"
  }
}

test poll_returns_while_the_command_still_runs {
  tempdir dir {
    let driver = script(dir, "driver", "IFS= read -r endpoint\necho ready\nIFS= read -r command\nIFS= read -r command\n")?
    let pending = shadowdriver.start(driver, "fixture", ["https://a.example"])?
    defer { let _ = shadowdriver.close(pending.handle) }
    let _ = shadowdriver.answer(pending)?
    let running = shadowdriver.send(pending.handle, {op: "hide"}, 60000)?
    assert shadowdriver.poll(running)? == null
    let late = shadowdriver.Pending(handle: running.handle, deadline: 0, starting: false)
    assert message(shadowdriver.poll(late)) == "driver: The browser did not answer."
  }
}

test options_win_over_variables_and_bctl_mints_an_endpoint {
  tempdir dir {
    let bctl = script(dir, "bctl", r"""printf '%s\n' "$*" >> "$0.log"
case $1:$2 in
up:broken) echo 'no image' >&2; exit 1 ;;
cdp-url:*) echo ws://127.0.0.1:2/minted ;;
esac
""")?
    env ({DEMO_BCTL: bctl.display(), DEMO_BACKEND: "bctl", DEMO_SESSION: "named", DEMO_CDP_URL: ""}) {
      assert shadowdriver.resolve("DEMO", "demo", null, null, null)? == shadowdriver.Resolved(session: "named", endpoint: "ws://127.0.0.1:2/minted")
      assert (dir / "bctl.log").read_text()? == "up named --profile named\ncdp-url named\n"
      assert shadowdriver.resolve("DEMO", "demo", "helium", null, null)? == shadowdriver.Resolved(session: null, endpoint: "http://127.0.0.1:9222")
      assert shadowdriver.resolve("DEMO", "demo", null, null, "ws://given")? == shadowdriver.Resolved(session: "named", endpoint: "ws://given")
      let broken = shadowdriver.resolve("DEMO", "demo", null, "broken", null)
      assert broken is Err(_)
      if let Err(e) = broken { assert "no image" in e.message and "bctl profile login broken" in e.message }
      assert shadowdriver.resolve("DEMO", "demo", "other", null, null) is Err(_)
    }
    env ({DEMO_SHADOWDRIVER: "/opt/tab"}) { assert shadowdriver.executable("DEMO")? == p"/opt/tab" }
  }
}
