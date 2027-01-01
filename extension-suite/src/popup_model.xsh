##! Presentation and URL eligibility for the suite popup.

## Describe the active tab's right-click override.
export pure arc_state(status: Str) -> Str {
  return if status == "" { "Not active" } else if status == "on" { "On for this tab" } else { "Off for this tab" }
}

## Name the action available for the current state.
export pure arc_toggle(status: Str) -> Str {
  return if status == "on" { "Disable right-click" } else { "Enable right-click" }
}

## Tansu can save only HTTP and HTTPS pages.
export pure tansu_url(url: Str) -> Bool {
  url.starts_with("http:") or url.starts_with("https:")
}
