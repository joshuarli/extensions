##! Submit an ad link through bypass.vip and wait for its result popup.

use browser
use control

const ORIGIN = "https://bypass.vip"

## Time limits for a run.
export type Timing = {
  result_wait_ms: Int,
  poll_ms: Int,
  command_timeout_ms: Int,
}

## Default time limits.
export const DEFAULT_TIMING = Timing(
  result_wait_ms: 300000,
  poll_ms: 1000,
  command_timeout_ms: 30000,
)

## One connected bypass.vip browser session.
export type Client = {tab: browser.Tab, run_: control.Run, timing: Timing}

# What the page shows: a result, an error, an open hCaptcha check, or none of them yet.
enum State { Resolved, Failed, Check, Waiting }
type Shown = {state: State, text: Str}

# The page shows every outcome in its popup: a link for a result, text for an error.
const READ_SCRIPT = r"""
() => {
  const popup = document.getElementById('popup');
  const body = document.getElementById('popup-body');
  if (popup && body && popup.style.display === 'block') {
    const link = body.querySelector('a');
    if (link && link.href) return {kind: 'resolved', text: link.href};
    return {kind: 'error', text: (body.textContent || '').trim()};
  }
  const open = Array.from(document.querySelectorAll('iframe')).some(frame => {
    if (!/^https:\/\/([^/]+\.)?hcaptcha\.com\//.test(frame.src)) return false;
    const box = frame.getBoundingClientRect();
    return box.width > 100 && box.height > 100 && box.right > 0 && box.bottom > 0
      && frame.checkVisibility({visibilityProperty: true, opacityProperty: true});
  });
  return {kind: open ? 'check' : 'waiting', text: ''};
}
"""

# Returns null once the link is submitted, or why it could not be.
const SUBMIT_SCRIPT = r"""
async () => {
  const input = document.getElementById('bypassInput');
  const button = document.getElementById('submitButton');
  if (!input || !button) return 'Bypass.vip form not found. The page layout may have changed.';
  const deadline = Date.now() + 15000;
  while (true) {
    input.value = __LINK__;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    if (!button.disabled) break;
    if (Date.now() > deadline) return 'Bypass.vip did not accept the link, or its hCaptcha script did not load.';
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  button.click();
  return null;
}
"""

## Open the visible tab and reach bypass.vip.
export proc connect(run_: control.Run, cdp_url: Str, timing: Timing = DEFAULT_TIMING) -> Result[Client, Error] {
  let tab = browser.open(run_, cdp_url, ORIGIN)?
  if let Err(error) = browser.navigate(tab, ORIGIN + "/", timing.command_timeout_ms) {
    let _ = browser.close(tab)
    return Err(error)
  }
  Ok(Client(tab:, run_:, timing:))
}

## Close the tab.
export proc close(client: Client) -> Result[Unit, Error] { browser.close(client.tab) }

proc submit(client: Client, link: Str) -> Result[Unit, Error] {
  let script = SUBMIT_SCRIPT.replace("__LINK__", with: json.encode(link)?)
  let refusal = browser.evaluate(client.tab, script, client.timing.command_timeout_ms)?.require(Str?)?
  if refusal != null { fail refusal }
  Ok(())
}

proc read(client: Client) -> Result[Shown, Error] {
  let found = browser.evaluate(client.tab, READ_SCRIPT, client.timing.command_timeout_ms)?
  let kind = json.get(found, ["kind"], "").require(Str)?
  let text = json.get(found, ["text"], "").require(Str)?
  let state: State = if kind == "resolved" { Resolved } else if kind == "error" { Failed } else if kind == "check" { Check } else if kind == "waiting" { Waiting } else { fail f"The page reader returned an unknown state: {kind}" }
  Ok(Shown(state:, text:))
}

## Submit the link once and return the resolved URL. When the page opens an
## hCaptcha check, bring the tab forward and wait for a person to complete it.
export proc resolve_link(client: Client, link: Str) -> Result[Str, Error] {
  let timing = client.timing
  submit(client, link)?
  let deadline = time.now() + timing.result_wait_ms
  var asked = false
  while true {
    let shown = read(client)?
    if shown.state is Resolved { return shown.text }
    if shown.state is Failed {
      let reason = if shown.text == "" { "Bypass.vip could not resolve the link." } else { shown.text }
      fail if asked { f"{reason} If the hCaptcha check expired or was closed, run again." } else { reason }
    }
    if shown.state is Check and !asked {
      asked = true
      browser.reveal(client.tab, timing.command_timeout_ms)?
      control.status_line("Bypass.vip needs an hCaptcha check. Complete it in the browser tab that just opened.")?
    }
    if time.now() > deadline {
      let waited = control.seconds_text(timing.result_wait_ms)
      fail if asked { f"The hCaptcha check was not completed within {waited}s. Run again to retry." } else { f"Bypass.vip gave no result within {waited}s." }
    }
    control.pause(client.run_, timing.poll_ms)?
  }
}
