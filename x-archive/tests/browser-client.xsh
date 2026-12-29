use browser
use interruption

type Bench = {dir: Path, driver: Path, signals: SqliteDb}

proc bench(ctx: TestContext) -> Result[Bench, Error] {
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/browser-driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "responses").mkdir()?
  (dir / "viewer").write("42")
  (dir / "handle").write("ada")
  (dir / "responses/Bookmarks.json").write("{\"data\":{\"timeline\":true}}")
  Bench(dir:, driver:, signals: interruption.open()?)
}

test opens_a_tab_and_replays_the_captured_operation { |ctx|
  let b = bench(ctx)?
  let tab = browser.open(b.driver, b.dir.display(), "i/bookmarks", ["Bookmarks"], b.signals, "sign in")?
  assert tab.viewer == "42"
  let reply = browser.request_once(tab, "Bookmarks", {count: 100})?
  assert json.get(reply.body, ["data", "timeline"])? == true
  assert browser.has_capture(tab, "Bookmarks")?
  assert !browser.has_capture(tab, "Likes")?
  assert browser.screen_name(tab, "42")? == "ada"
  let _ = browser.close(tab)
}

test classifies_graphql_and_transport_failures { |ctx|
  let b = bench(ctx)?
  let tab = browser.open(b.driver, b.dir.display(), "i/bookmarks", ["Bookmarks"], b.signals, "sign in")?
  (b.dir / "Bookmarks.faults").write("error\n")
  match browser.request_once(tab, "Bookmarks", {}) {
    Err(e) => {
      match e {
        browser.Failure.Query {message, transient} => {
          assert transient
          assert message == "X GraphQL returned an error: Query: Unspecified", message
        }
        other => fail "expected a transient query failure"
      }
    }
    Ok(_) => fail "expected a transient query failure"
  }
  (b.dir / "Bookmarks.faults").write("garbage\n")
  match browser.request_once(tab, "Bookmarks", {}) {
    Err(e) => {
      match e {
        browser.Failure.Response {message} => assert message == "X returned invalid JSON.", message
        other => fail "expected a response failure"
      }
    }
    Ok(_) => fail "expected a response failure"
  }
  (b.dir / "Bookmarks.faults").write("403\n")
  match browser.request_once(tab, "Bookmarks", {}) {
    Err(e) => {
      match e {
        browser.Failure.Auth {message} => assert message == "X rejected the session (HTTP 403). Revisit X and try again.", message
        other => fail "expected an auth failure"
      }
    }
    Ok(_) => fail "expected an auth failure"
  }
  (b.dir / "Bookmarks.faults").write("switch\n")
  match browser.request_once(tab, "Bookmarks", {}) {
    Err(e) => {
      match e {
        browser.Failure.Auth {message} => assert message == "X account switched during the request. The response was discarded.", message
        other => fail "expected an account-switch failure"
      }
    }
    Ok(_) => fail "expected an account-switch failure"
  }
  let _ = browser.close(tab)
}
