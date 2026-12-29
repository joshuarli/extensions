use popup_model

test checked_popup_matches_the_native_module_and_typescript { |ctx|
  let script = path.absolute(ctx.file)?.parent() / "popup-reference.mjs"
  let inputs = ["", "on", "off", "ON", "🌎", "http:", "https://example.org", "http://x", "https", "HTTP://x", "file:///tmp", "chrome://settings"]
  let expected = [{state: popup_model.arc_state(value), toggle: popup_model.arc_toggle(value), save: popup_model.tansu_url(value)} for value in inputs]
  let result = process.capture(process.command_argv("node", ["node", script.display()], stdin: bytes.from_text(json.encode(inputs)?)))?
  assert result.status.ok, result.stderr.decode_lossy()
  assert json.decode(result.stdout.utf8()?)? == json.decode(json.encode(expected)?)?
}
