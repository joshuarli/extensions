use browser
use request

test exchanges_commands_without_echoing_secrets {
  tempdir dir {
    let driver = dir / "driver"
    driver.write("#!/bin/sh\nIFS= read -r endpoint\nprintf '{\"ready\":true}\\n'\nIFS= read -r command\nprintf '{\"ok\":true,\"value\":\"https://chatgpt.com/\"}\\n'\nIFS= read -r command\nprintf '{\"ok\":true,\"value\":{\"status\":200}}\\n'\nIFS= read -r command\nprintf '{\"ok\":false,\"error\":\"secret\"}\\n'\n", mode: 0o755)
    let tab = browser.open(driver, "fixture")?
    defer { browser.close(tab) }
    let response = browser.call(tab, {op: "evaluate", token: "secret"}, 1000)?
    assert json.get(response, ["status"], null) == 200
    let failed = browser.call(tab, {op: "evaluate", token: "secret"}, 1000)
    assert failed is Err(_)
    if let Err(e) = failed { assert "secret" not in e.message }
  }
}

test fetch_rejects_cross_origin_paths {
  tempdir dir {
    let driver = dir / "driver"
    driver.write("#!/bin/sh\nIFS= read -r endpoint\nprintf '{\"ready\":true}\\n'\nIFS= read -r command\nprintf '{\"ok\":true,\"value\":\"https://chatgpt.com/\"}\\n'\nIFS= read -r command\nprintf '{\"ok\":true,\"value\":{\"status\":200,\"body\":\"{}\"}}\\n'\n", mode: 0o755)
    let tab = browser.open(driver, "fixture")?
    defer { browser.close(tab) }
    assert request.fetch(tab, "//evil.example/", "secret") is Err(_)
    assert request.fetch(tab, "/api/auth/session", null)? == request.Response(status: 200, body: "{}")
  }
}
