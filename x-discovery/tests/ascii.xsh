use collation

test every_printable_pair {
  let oracle = "const chars = Array.from({length:95}, (_, i) => String.fromCharCode(i+32)); process.stdout.write(chars.sort((a,b) => a.localeCompare(b, 'en')).join(''))"
  let reference = run.capture --text node -e $oracle
  assert reference.status.ok, reference.stderr
  let order = reference.stdout
  assert order.count_chars() == 95
  for i in range(95) {
    for j in range(95) {
      let expected = if i == j { 0 } else if i < j { -1 } else { 1 }
      assert collation.compare(order[i..i + 1], order[j..j + 1])? == expected
    }
  }
}

test case_follows_primary_order {
  assert collation.compare("a", "A")? == -1
  assert collation.compare("A", "a_")? == -1
  assert collation.compare("a_", "a1")? == -1
  assert collation.compare("aB", "Aa")? == 1
  assert collation.compare("aB", "Ab")? == -1
  assert collation.compare("", "")? == 0
  assert collation.compare("é", "a") is Err(_)
}
