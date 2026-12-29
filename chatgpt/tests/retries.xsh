use browser
use client
use session

test reauthentication_checks_account_before_retry {
  tempdir dir {
    let driver = dir / "driver"
    driver.write("#!/bin/sh\nIFS= read -r endpoint\nprintf '{\"ready\":true}\\n'\nIFS= read -r command\nprintf '{\"ok\":true,\"value\":\"https://chatgpt.com/\"}\\n'\nIFS= read -r command\nprintf '{\"ok\":true,\"value\":{\"status\":401,\"body\":\"\"}}\\n'\nIFS= read -r command\nprintf '%s\\n' '{\"ok\":true,\"value\":{\"status\":200,\"body\":\"{\\\"user\\\":{\\\"id\\\":\\\"other\\\"},\\\"accessToken\\\":\\\"new\\\"}\"}}'\n", mode: 0o755)
    let tab = browser.open(driver, "fixture")?
    defer { browser.close(tab) }
    let result = client.get(tab, session.Session(account_id: "original", token: "old"), "/backend-api/conversations")
    assert result is Err(session.Failure.ChangedAccount {..})
  }
}
