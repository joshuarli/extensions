##! Printable ASCII tie-breaking for discovery handles and query keys.

const ORDER = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz"

## Compare printable ASCII as English localeCompare does, considering case last.
export pure compare(left: Str, right: Str) -> Result[Int, Error] {
  if !rx"[^ -~]".find(left).is_empty() or !rx"[^ -~]".find(right).is_empty() {
    fail "Discovery comparison requires printable ASCII"
  }
  let a = left.lower()
  let b = right.lower()
  let n = a.count_chars()
  let m = b.count_chars()
  for i in range(if n < m { n } else { m }) {
    let x = a[i..i + 1]
    let y = b[i..i + 1]
    if x != y {
      let first = ORDER.find(x)
      let second = ORDER.find(y)
      if first == null or second == null { fail "Incomplete ASCII collation order" }
      return if first < second { -1 } else { 1 }
    }
  }
  if n != m { return if n < m { -1 } else { 1 } }
  if left == right { return 0 }
  if left > right { -1 } else { 1 }
}

## Sort handles by the same alphabet and case order as compare.
export pure key(name: Str) -> Result[Str, Error] {
  var primary = ""
  var secondary = ""
  for letter in name {
    let index = ORDER.find(letter.lower())
    guard index != null else { fail "Discovery comparison requires printable ASCII" }
    primary += f"{100 + index}"
    secondary += if letter == letter.lower() { "0" } else { "1" }
  }
  primary + "!" + secondary
}
