##! Group caption segments into transcript paragraphs.

use srt

const END = rx"""[.!?。！？]["'’”)」』）]*\s*$"""
const QUESTION = rx"""[?？]["'’”)」』）]*\s*$"""
const MARKER = rx"^(>>|-\s)"
const STRIP = rx"^(>>\s*|-\s+)"
const AFFIRMATIVE = rx"(?i)^(mhm|yeah|yes|yep|right|okay|ok|absolutely|sure|exactly|uh-huh|mm-hmm)[.!,]?\s+"
const CJK = rx"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]"

## A paragraph and its speaker transition.
export type Group = {start: Float, text: Str, speaker_change: Bool, speaker: Int?}
type Turn = {start: Float, segments: List[srt.Segment], speaker_change: Bool, speaker: Int?}
type Break = {segments: List[srt.Segment], index: Int}

pure words(text: Str) -> Int {
  let count = CJK.find(text).len()
  let rest = CJK.replace(text, with: " ").trim()
  count + (if rest == "" { 0 } else { rx"\s+".find(rest).len() + 1 })
}

pure flush(groups: List[Group], pending: List[srt.Segment]) -> List[Group] {
  return groups when pending.is_empty()
  let text = [segment.text for segment in pending].join(" ").trim()
  if text == "" { groups } else { groups + [Group(start: pending[0].start, text:, speaker_change: false, speaker: null)] }
}

pure natural_break(pending: List[srt.Segment]) -> Break {
  return Break(segments: pending, index: -1) when pending.len() <= 1
  let min_start = pending[0].start + 15.0
  var i = pending.len()
  while i > 0 {
    i -= 1
    let segment = pending[i]
    break when segment.start < min_start
    let found = rx"""^(.*[.!?]["'’”)]*)\s+([A-Z].*)$|^(.*[。！？][」』）]*)([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff].*)$""".captures(segment.text)
    if !found.is_empty() {
      let before = if found[1] != "" { found[1] } else { found[3] }
      let after = if found[2] != "" { found[2] } else { found[4] }
      let segments = pending[..i] + [srt.Segment(start: segment.start, text: before), srt.Segment(start: segment.start, text: after)] + pending[i + 1..]
      return Break(segments:, index: i + 1)
    }
  }
  var best = -1
  var gap = 0.0
  for index, segment in pending {
    continue if index == 0 or segment.start < min_start
    let difference = segment.start - pending[index - 1].start
    if difference >= gap { gap = difference; best = index }
  }
  Break(segments: pending, index: best)
}

pure sentences(segments: List[srt.Segment]) -> List[Group] {
  var groups: List[Group] = []
  var pending: List[srt.Segment] = []
  for segment in segments {
    if !pending.is_empty() and segment.start - pending[-1].start > 20.0 {
      groups = flush(groups, pending)
      pending = []
    }
    pending += [segment]
    if END.matches(segment.text) {
      groups = flush(groups, pending)
      pending = []
    } else if segment.start - pending[0].start >= 30.0 {
      let split = natural_break(pending)
      if split.index > 0 and split.index < split.segments.len() {
        groups = flush(groups, split.segments[..split.index])
        pending = split.segments[split.index..]
      } else {
        groups = flush(groups, pending)
        pending = []
      }
    }
  }
  flush(groups, pending)
}

pure short(text: Str) -> Bool { words(text) > 0 and words(text) <= 3 and END.matches(text) }

pure merge(groups: List[Group]) -> List[Group] {
  return [] when groups.is_empty()
  var output = [groups[0]]
  var first = true
  for index, next in groups {
    continue if index == 0
    let last = output.len() - 1
    let current = output[last]
    if !short(current.text) and !short(next.text) and !(first and words(current.text) < 8) and !QUESTION.matches(current.text) and !QUESTION.matches(next.text) and words(current.text) + words(next.text) <= 80 and next.start - current.start <= 45.0 {
      output[last].text += " " + next.text
    } else {
      output += [next]
      first = false
    }
  }
  output
}

pure split_affirmative(turn: Turn) -> List[Turn] {
  return [turn] when turn.speaker == null or turn.segments.is_empty()
  let first = turn.segments[0]
  let found = AFFIRMATIVE.find(first.text)
  return [turn] when found.is_empty() or rx",\s*$".matches(found[0].text)
  let remainder = first.text.byte_slice(found[0].end).trim()
  var rest = turn.segments[1..]
  if remainder != "" { rest = [srt.Segment(start: first.start, text: remainder)] + rest }
  var count = 0
  for segment in rest { count += words(segment.text) }
  return [turn] when count < 30 or rest.is_empty()
  let other = if turn.speaker == 0 { 1 } else { 0 }
  [Turn(start: turn.start, segments: [srt.Segment(start: first.start, text: found[0].text.trim_end())], speaker_change: turn.speaker_change, speaker: turn.speaker), Turn(start: rest[0].start, segments: rest, speaker_change: true, speaker: other)]
}

## Group raw captions using sentence and speaker boundaries.
export pure by_transcript(segments: List[srt.Segment]) -> List[Group] {
  guard [segment for segment in segments if MARKER.matches(segment.text)].is_empty() else {
    var current: Turn? = null
    var speaker = -1
    var previous = ""
    let turns: List[Turn] = collect {
      for segment in segments {
        let clean = STRIP.replace(segment.text, with: "")
        let changed = MARKER.matches(segment.text) and (END.matches(previous) or previous == "") and ! rx",\s*$".matches(
          previous,
        )
        if changed {
          if let turn = current { yield turn }
          speaker = (speaker + 1) % 2
          current = Turn(
            start: segment.start,
            segments: [srt.Segment(start: segment.start, text: clean)],
            speaker_change: true,
            speaker:,
          )
        } else {
          let turn = current ?? Turn(start: segment.start, segments: [], speaker_change: false, speaker: null)
          current = Turn(
            start: turn.start,
            segments: turn.segments + [srt.Segment(start: segment.start, text: clean)],
            speaker_change: turn.speaker_change,
            speaker: turn.speaker,
          )
        }

        previous = clean
      }

      if let turn = current { yield turn }
    }
    let output: List[Group] = collect {
      for turn in turns {
        for part in split_affirmative(turn) {
          let groups = sentences(part.segments)
          let split = if part.speaker == null { groups } else { merge(groups) }
          for index, group in split {
            yield Group(
              group.start,
              group.text,
              index == 0 and part.speaker_change,
              part.speaker,
            )
          }
        }
      }
    }
    return output
  }
  sentences(segments)
}
