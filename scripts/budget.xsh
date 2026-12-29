##! Compare paired CPU costs per work unit independently of host load.

pure number(value: Any) -> Float {
  if let Ok(i) = value.require(Int) { return i.float() }
  value.require(Float) ?? 0.0
}

pure cost(sample: Any) -> Float {
  let work = number(json.get(sample, ["work"], null))
  let cpu = number(json.get(sample, ["cpuSeconds"], null))
  if work <= 0.0 or cpu <= 0.0 { 0.0 } else if work < 1.0 { cpu } else { cpu / work }
}

pure samples(value: Any) -> List[Any] {
  json.get(value, ["samples"], value).require(List[Any]) ?? []
}

## Compare the median paired ratio against both spread and a ten percent floor.
export pure compare(baseline: Any, candidate: Any) -> Map[Any] {
  let before = samples(baseline)
  let after = samples(candidate)
  let pairs: List[Float] = collect {
    for i in range(before.len()) {
      break when i >= after.len()
      let a = cost(before[i])
      let b = cost(after[i])
      if a > 0.0 and b > 0.0 { yield b / a }
    }
  }
  let n = pairs.len()
  if n < 5 { return {verdict: "inconclusive", reason: f"only {n} usable pairs", pairs: n} }
  let sorted = pairs |> sort() |> collect()
  let middle = n / 2
  let ratio = if n % 2 == 1 { sorted[middle] } else { (sorted[middle - 1] + sorted[middle]) / 2.0 }
  let spread = sorted[n - 1] - sorted[0]
  let threshold = if spread > 0.1 { spread } else { 0.1 }
  let verdict = if ratio > 1.0 + threshold { "regression" } else { "within" }
  {verdict, ratio, spread, pairs: n}
}
