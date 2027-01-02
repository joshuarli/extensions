##! Submit an ad link through bypass.vip in a hidden Shadowdriver tab.

use browser
use control
use vision

## The bypass.vip origin.
export const ORIGIN = "https://bypass.vip"

## Retry, pacing and wait rules for a run.
export type Timing = {
  challenge_wait_ms: Int,
  challenge_poll_ms: Int,
  submit_timeout_ms: Int,
  navigation_timeout_ms: Int,
}

## Default timing rules.
export const DEFAULT_TIMING = Timing(
  challenge_wait_ms: 300000,
  challenge_poll_ms: 1000,
  submit_timeout_ms: 60000,
  navigation_timeout_ms: 30000,
)

## One connected bypass.vip browser session.
export type Client = {tab: browser.Tab, run_: control.Run, timing: Timing, backend: vision.Backend?}

## What a submission attempt returned.
export type Outcome = {kind: Str, result: Str?, message: Str?}

# Poll the result popup for a visible link, an error message or nothing yet.
const READ_SCRIPT = r"""
() => {
  const popup = document.getElementById('popup');
  const body = document.getElementById('popup-body');
  if (!popup || !body || popup.style.display !== 'block') return null;
  const link = body.querySelector('a');
  if (link && link.href) return {kind: 'resolved', result: link.href, message: null};
  const text = (body.textContent || '').trim();
  if (text !== '') return {kind: 'error', result: null, message: text};
  return null;
}
"""

# Fill the input and submit through the site's own form, waiting for the popup.
# The invisible hCaptcha executes inside the page; when a human must complete
# it, the attempt returns pending and the caller shows the page.
const SUBMIT_SCRIPT = r"""
async () => {
  const input = document.getElementById('bypassInput');
  const button = document.getElementById('submitButton');
  if (!input || !button) return {kind: 'error', result: null, message: 'Bypass.vip form not found. The page layout may have changed.'};
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  const started = Date.now();
  while (typeof window.hcaptcha !== 'object' || button.disabled) {
    if (Date.now() - started > 15000) break;
    setValue.call(input, __LINK__);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    await new Promise(r => setTimeout(r, 200));
  }
  if (button.disabled) return {kind: 'pending', result: null, message: null};
  button.click();
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const popup = document.getElementById('popup');
    if (popup && popup.style.display === 'block') {
      const body = document.getElementById('popup-body');
      const link = body ? body.querySelector('a') : null;
      if (link && link.href) return {kind: 'resolved', result: link.href, message: null};
      const text = body ? (body.textContent || '').trim() : '';
      if (text !== '') return {kind: 'error', result: null, message: text};
    }
    // The challenge frame is open: hand off to the solver at once instead
    // of waiting out the popup deadline.
    if (Array.from(document.querySelectorAll('iframe')).some(f => { const r = f.getBoundingClientRect(); return r.width > 100 && r.height > 100; })) {
      return {kind: 'pending', result: null, message: null};
    }
    await new Promise(r => setTimeout(r, 250));
  }
  return {kind: 'pending', result: null, message: null};
}
"""

## Open the visible tab and reach the bypass.vip origin.
export proc connect(run_: control.Run, cdp_url: Str, timing: Timing = DEFAULT_TIMING, backend: vision.Backend? = null) -> Result[Client, Error> {
  control.check(run_)?
  let tab = browser.open(run_, browser.driver()?, cdp_url, ORIGIN)?
  let reached = try {
    let _ = browser.navigate(tab, ORIGIN + "/", timing.navigation_timeout_ms)?
    Ok(())
  }
  match reached {
    Ok(_) => Ok(Client(tab:, run_:, timing:, backend:)),
    Err(error) => {
      let _ = browser.close(tab)
      Err(error)
    }
  }
}

## Close the hidden tab.
export proc close(client: Client) -> Result[Unit, Error] {
  browser.close(client.tab)
}

proc outcome_of(value: Any) -> Result[Outcome, Error] {
  let record = value.require(Map[Any])?
  let kind = json.get(record, ["kind"], "").require(Str) ?? ""
  if kind not in ["resolved", "error", "pending"] { fail f"Bypass.vip returned an unknown submission state: {kind}" }
  Outcome(
    kind:,
    result: json.get(record, ["result"], null).require(Str?)?,
    message: json.get(record, ["message"], null).require(Str?)?,
  )
}

## Submit once in the hidden tab and read whatever the page reports.
export proc submit(client: Client, link: Str) -> Result[Outcome, Error] {
  let script = SUBMIT_SCRIPT.replace("__LINK__", with: json.encode(link)?)
  let value = browser.evaluate(client.tab, script, client.timing.submit_timeout_ms + 15000)?
  outcome_of(value)
}

## Read the popup without resubmitting, for the poll after a handoff.
export proc poll(client: Client) -> Result[Outcome?, Error] {
  let value = browser.evaluate(client.tab, READ_SCRIPT, client.timing.navigation_timeout_ms)?
  if value == null { return null }
  let outcome = outcome_of(value)?
  if outcome.kind == "pending" { return null }
  Ok(outcome)
}

# Wait until the challenge frame is rendered on screen (not parked off it).
proc await_challenge_frame(client: Client) -> Result[Unit, Error> {
  let deadline = time.now() + client.timing.navigation_timeout_ms
  while time.now() < deadline {
    let ready = browser.evaluate(client.tab, "() => Array.from(document.querySelectorAll('iframe')).some(f => { const r = f.getBoundingClientRect(); return r.width > 100 && r.height > 100 && r.x >= 0 && r.y >= 0; })", 10000)?
    if ready.require(Bool) ?? false { return Ok(()) }
    control.pause(client.run_, client.timing.challenge_poll_ms)?
  }
  fail "The challenge frame did not appear."
}

## Solve the open challenge with the vision backend: screenshot, ask the
## model for the target, click it, and wait for the popup. Returns the
## outcome once the page reports one, or pending when the challenge is
## still open. The tab is visible from the start, so the click lands on
## the same page the model saw.
export proc solve_once(client: Client, link: Str, deadline: Int) -> Result[Outcome, Error> {
  let timing = client.timing
  let frame_value = browser.evaluate(client.tab, "() => { const f = Array.from(document.querySelectorAll('iframe')).find(i => { const r = i.getBoundingClientRect(); return r.width > 100 && r.height > 100 && r.x >= 0 && r.y >= 0; }); if (!f) return null; const r = f.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; }", 10000)?
  if frame_value == null {
    # The widget reset after a failed attempt: submit afresh.
    return submit(client, link)
  }
  await_challenge_frame(client)?
  let frame = frame_value.require(Map[Any])?
  let box = {x: json.get(frame, ["x"], 0).require(Int) ?? 0, y: json.get(frame, ["y"], 0).require(Int) ?? 0, w: json.get(frame, ["w"], 0).require(Int) ?? 0, h: json.get(frame, ["h"], 0).require(Int) ?? 0}
  let geometry = browser.evaluate(client.tab, "() => ({dpr: window.devicePixelRatio || 1})", 10000)?.require(Map[Any])?
  let scale = json.get(geometry, ["dpr"], 1.0).require(Float) ?? 1.0
  guard let backend = client.backend else { fail "No vision backend configured." }
  let png = browser.screenshot_clip(client.tab, box, timing.navigation_timeout_ms)?
  match vision.is_memory_challenge(backend, png) {
    Ok(true) => return solve_memory(client, link)
    else => ()
  }
  let debug = e"RESOLVE_DEBUG" ?? ""
  if debug != "" { fp"{debug}".write(png)? }
  var tried: List[vision.Point] = []
  var current = png
  for _ in range(3) {
    if time.now() > deadline { break }
    let located = vision.locate(backend, current, box.w, box.h, 2.0, box.x, box.y, tried)
    let candidates = match located {
      Ok(value) => value
      Err(_) => {
        # A slow vision call must not kill the run: re-screenshot and retry.
        current = browser.screenshot_clip(client.tab, box, timing.navigation_timeout_ms)?
        continue
      }
    }
    if debug != "" { eprint f"locate -> {json.encode(candidates)?} box {json.encode(box)?} scale {scale}" }
    var clicked = false
    for point in candidates.points {
      tried += [point]
      browser.click(client.tab, point.x, point.y, timing.navigation_timeout_ms)?
      control.pause(client.run_, 1500)?
      if let found = poll(client)? { return found }
      clicked = true
    }
    if !clicked { break }
    # Re-screenshot: a wrong click may have refreshed the round.
    current = browser.screenshot_clip(client.tab, box, timing.navigation_timeout_ms)?
    match vision.is_memory_challenge(backend, current) {
      Ok(true) => return solve_memory(client, link)
      else => ()
    }
  }
  Outcome(kind: "pending", result: null, message: null)
}

## Solve a memory challenge: enumerate the islands once, watch the
## animal hop, and click the island never visited. The animal visits
## islands in turn; once every island but one has been seen, the
## remaining one is the answer.
export proc solve_memory(client: Client, link: Str) -> Result[Outcome, Error> {
  let timing = client.timing
  guard let backend = client.backend else { fail "No vision backend configured." }
  let frame_value = browser.evaluate(client.tab, "() => { const f = Array.from(document.querySelectorAll('iframe')).find(i => { const r = i.getBoundingClientRect(); return r.width > 100 && r.height > 100 && r.x >= 0 && r.y >= 0; }); if (!f) return null; const r = f.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; }", 10000)?
  if frame_value == null { return submit(client, link) }
  let frame = frame_value.require(Map[Any])?
  let box = {x: json.get(frame, ["x"], 0).require(Int) ?? 0, y: json.get(frame, ["y"], 0).require(Int) ?? 0, w: json.get(frame, ["w"], 0).require(Int) ?? 0, h: json.get(frame, ["h"], 0).require(Int) ?? 0}
  let first_png = browser.screenshot_clip(client.tab, box, timing.navigation_timeout_ms)?
  let islands = vision.islands(backend, first_png)?
  if islands.len() < 2 { fail "The vision model found fewer than two islands." }
  var visited: List[Int] = []
  let deadline = time.now() + timing.challenge_wait_ms
  while time.now() < deadline {
    let png = browser.screenshot_clip(client.tab, box, timing.navigation_timeout_ms)?
    if let found = poll(client)? { return found }
    if let animal = vision.animal_at(backend, png)? {
      let point = vision.Point(x: animal.x / 2 + box.x, y: animal.y / 2 + box.y)
      var nearest: Int? = null
      var best = 1000000000
      for index in range(islands.len()) {
        let island = vision.Point(x: islands[index].x / 2 + box.x, y: islands[index].y / 2 + box.y)
        let dx = point.x - island.x
        let dy = point.y - island.y
        let distance = if dx < 0 { -dx } else { dx } + (if dy < 0 { -dy } else { dy })
        if distance < best { best = distance; nearest = index }
      }
      if let island = nearest {
        if island not in visited { visited += [island] }
      }
    }
    if visited.len() == islands.len() - 1 {
      var remaining: Int? = null
      for index in range(islands.len()) {
        if index not in visited { remaining = index }
      }
      if let target = remaining {
        let point = vision.Point(x: islands[target].x / 2 + box.x, y: islands[target].y / 2 + box.y)
        browser.click(client.tab, point.x, point.y, timing.navigation_timeout_ms)?
        control.pause(client.run_, 1500)?
        if let found = poll(client)? { return found }
        return Outcome(kind: "pending", result: null, message: null)
      }
    }
    control.pause(client.run_, 1000)?
  }
  Outcome(kind: "pending", result: null, message: null)
}

## Submit, then solve the challenge with the vision model until the page
## reports a result or the wait ends. Without a backend the run falls
## back to the visible tab and waits for a human.
export proc await_human(client: Client, link: Str) -> Result[Outcome, Error> {
  let timing = client.timing
  control.status_line(f"Bypass.vip is showing a challenge. Solving it with the vision model; waiting up to {control.seconds_text(timing.challenge_wait_ms)}s.")?
  browser.reveal(client.tab, timing.navigation_timeout_ms)?
  let deadline = time.now() + timing.challenge_wait_ms
  var attempt = submit(client, link)?
  if attempt.kind != "pending" { return attempt }
  if client.backend == null {
    control.status_line("No vision backend configured. Complete the check in the browser window.")?
    while time.now() < deadline {
      control.pause(client.run_, timing.challenge_poll_ms)?
      if let found = poll(client)? { return found }
      attempt = submit(client, link)?
      if attempt.kind != "pending" { return attempt }
    }
    return Outcome(kind: "pending", result: null, message: null)
  }
  while time.now() < deadline {
    control.pause(client.run_, timing.challenge_poll_ms)?
    if let found = poll(client)? { return found }
    attempt = solve_once(client, link, deadline)?
    if attempt.kind != "pending" { return attempt }
  }
  Outcome(kind: "pending", result: null, message: null)
}

## Submit until a result or error appears, handing off to a human once when
## the page waits on a challenge. A second pending result fails the run.
export proc resolve_link(client: Client, link: Str) -> Result[Str, Error] {
  let first = submit(client, link)?
  if first.kind == "resolved" { return first.result ?? "" }
  if first.kind == "error" { fail first.message ?? "Bypass.vip could not resolve the link." }
  let handed = await_human(client, link)?
  if handed.kind == "resolved" { return handed.result ?? "" }
  if handed.kind == "error" { fail handed.message ?? "Bypass.vip could not resolve the link." }
  fail "Bypass.vip still waits on a challenge. Complete the check in the browser and run again."
}
