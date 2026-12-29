##! SRT rendering for transcript segments.

## A caption group with its start in seconds.
export type Segment = {start: Float, text: Str}

pure pad(value: Int, width: Int) -> Result[Str, Error] {
  let text = f"{value}"
  let count = width - text.count_chars()
  "0".repeat(if count > 0 { count } else { 0 })? + text
}

pure remainder(value: Float, divisor: Float) -> Result[Float, Error] {
  let floored = (value / divisor).floor()?
  let quotient = if value < 0.0 and floored.float() * divisor != value { floored + 1 } else { floored }
  value - quotient.float() * divisor
}

pure timestamp(seconds: Float) -> Result[Str, Error] {
  let h = (seconds / 3600.0).floor()?
  let m = (remainder(seconds, 3600.0)? / 60.0).floor()?
  let s = (remainder(seconds, 60.0)?).floor()?
  let ms = (remainder(seconds, 1.0)? * 1000.0).floor()?
  f"{pad(h, 2)?}:{pad(m, 2)?}:{pad(s, 2)?},{pad(ms, 3)?}"
}

## Format caption groups as SRT cues.
export pure build(segments: List[Segment]) -> Result[Str, Error] {
  let cues: List[Str] = collect {
    for index, segment in segments {
      let end = if index + 1 < segments.len() { segments[index + 1].start } else { segment.start + 5.0 }
      yield f"{index + 1}\n{timestamp(segment.start)?} --> {timestamp(end)?}\n{segment.text}"
    }
  }
  cues.join("\n\n") + "\n"
}
