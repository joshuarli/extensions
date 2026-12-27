##! Runs letterboxd/page.js in the Shadowdriver tab and returns its JSON records.

use browser

const PAGE_FILE = "page.js"

## Evaluate letterboxd/page.js with one request object and return its value.
export proc call(tab: browser.Tab, input: Any, timeout_ms: Int) -> Result[Any, Error] {
  let page_path = (module.path() ?? p"page.xsh").parent() / PAGE_FILE
  let source = page_path.read_text()?
  let encoded = json.encode(input)?
  let function_code = f"(async () => {{\nconst input = {encoded}\n{source}\nreturn await letterboxdPage(input);\n}})"
  browser.evaluate(tab, function_code, timeout_ms)
}
