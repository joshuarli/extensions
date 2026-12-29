use resources
use assemble

test local_policy {
  for host in ["0.0.0.0", "127.1", "0x7f000001", "10.0.0.4", "100.64.0.1", "172.31.0.1", "192.168.0.1", "169.254.0.1", "localhost.", "home.local", "internal", "test.home.arpa", "[::1]", "[::ffff:127.0.0.1]", "[fc00::1]", "[febf::1]"] {
    let origin = net.parse_url(f"http://{host}")?.origin
    assert resources.admit(f"http://{host}/a", "https://example.org") is Err(_), host
    assert resources.admit(f"http://{host}/a", origin) is Ok(_), host
  }
  assert resources.admit("https://images.example.org/", null) is Ok(_)
  assert resources.admit("file:///etc/hosts", null) is Err(_)
  assert resources.admit("https://name@example.org/", null) is Err(_)
}

test redirect_policy_and_token_indices { |ctx|
  let source = "https://example.org"
  let url = source + "/image"
  let payload = json.decode(json.encode({pageUrl: "http://127.0.0.1/", title: "Test", capturedAtMs: 1700000000000, pageHtml: "桜 onefile-resource-0 onefile-resource-01 onefile-resource-10", resources: [{url: url, kind: "image"}], unresolved: []})?)?.require(assemble.Payload)?
  let response = {status: 302, reason: "Redirect", bytes: 0, headers: [{name: "Location", value: "http://127.0.0.1/"}], url: url, effective_url: url, redirect_count: 0, body: b"", truncated: false}
  test.mock(ctx, "net.request_many", {pool: "onefile"}, Ok([Ok(response)]))
  let archive = assemble.build(payload, source)?
  assert archive.html == "桜 onefile-missing onefile-resource-01 onefile-resource-10"
  assert archive.files.is_empty()
  assert archive.metadata.unresolved[0].reason.starts_with("Cross-origin local resource refused")
}

test chromium_capture { |ctx|
  if (e"SHADOWDRIVER_CHROMIUM_BINARY" ?? "") == "" { return test.skip("Set SHADOWDRIVER_CHROMIUM_BINARY to exercise real tab capture.") }
  let tests = path.absolute(ctx.file)?.parent()
  let root = tests.parent().parent()
  let script = tests / "capture.mjs"
  let out = test.temp_dir(ctx)?
  let result = run.capture --text node $script $root $out
  assert result.status.ok, result.stderr
}
