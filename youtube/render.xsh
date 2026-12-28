##! Render grouped captions and chapter headings.

use chapters
use paragraphs
use srt

pure pad(value: Int) -> Str {
  if value < 10 { f"0{value}" } else { f"{value}" }
}

pure timestamp(seconds: Float) -> Str {
  let whole = seconds.floor() ?? 0
  let hours = whole / 3600
  let minutes = (whole % 3600) / 60
  let remaining = whole % 60
  if hours > 0 { f"{hours}:{pad(minutes)}:{pad(remaining)}" } else { f"{minutes}:{pad(remaining)}" }
}

## Format paragraph timestamps and headings.
export pure text(groups: List[paragraphs.Group], markers: List[chapters.Chapter]) -> Str {
  let sorted = markers |> sort-by { .start } |> collect
  var index = 0
  var lines: List[Str] = []
  for group in groups {
    while index < sorted.len() and sorted[index].start <= group.start {
      if !lines.is_empty() { lines += [""] }
      lines += [f"### {sorted[index].title}", ""]
      index += 1
    }
    if group.speaker_change and !lines.is_empty() { lines += [""] }
    lines += [f"**{timestamp(group.start)}** · {group.text}"]
  }
  lines.join("\n")
}

## Format the same paragraphs as SRT.
export pure subtitles(groups: List[paragraphs.Group]) -> Result[Str, Error] {
  srt.build([srt.Segment(start: group.start, text: group.text) for group in groups])
}
