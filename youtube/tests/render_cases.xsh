use chapters
use paragraphs
use render

test renders_chapters_and_speaker_breaks {
  let groups = [paragraphs.Group(start: 0.0, text: "Hello.", speaker_change: false, speaker: null), paragraphs.Group(start: 65.0, text: "World.", speaker_change: true, speaker: 0)]
  let markers = [chapters.Chapter(start: 60.0, title: "Section")]
  assert render.text(groups, markers) == "**0:00** · Hello.\n\n### Section\n\n\n**1:05** · World."
  assert render.subtitles(groups)? == "1\n00:00:00,000 --> 00:01:05,000\nHello.\n\n2\n00:01:05,000 --> 00:01:10,000\nWorld.\n"
}
