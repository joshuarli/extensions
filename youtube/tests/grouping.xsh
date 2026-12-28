use paragraphs
use srt
use captions

test groups_shared_captions { |ctx|
  let cases = json.read(path.absolute(ctx.file)?.parent().parent() / "fixtures/groups.json")?.require(List[Any])?
  for item in cases {
    let row = item.require(Map[Any])?
    let inputs = row["segments"].require(List[Any])?
    let segments: List[srt.Segment] = collect {
      for input in inputs {
        let value = input.require(Map[Any])?
        let start = json.get(value, ["start"], 0.0)
        let time = if let Ok(n) = start.require(Float) { n } else { (start.require(Int)?).float() }
        yield srt.Segment(start: time, text: value["text"].require(Str)?)
      }
    }
    let actual = paragraphs.by_transcript(segments)
    let expected = row["expected"].require(List[Any])?
    assert actual.len() == expected.len()
    for index, found in actual {
      let value = expected[index].require(Map[Any])?
      let start = value["start"]
      let time = if let Ok(n) = start.require(Float) { n } else { (start.require(Int)?).float() }
      assert found.start == time and found.text == value["text"].require(Str)?
      assert found.speaker_change == value["speakerChange"].require(Bool)?
      assert found.speaker == json.get(value, ["speaker"], null)
    }
  }
}

test groups_captured_captions { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let xml = (root / "extension-youtube-transcript/test/fixtures/UH6HCSNs7Os-caption.xml").read_text()?
  let expected = json.read(root / "youtube/fixtures/captured-groups.json")?.require(List[Any])?
  let actual = paragraphs.by_transcript(captions.parse(xml)?)
  assert actual.len() == expected.len()
  for index, found in actual {
    let value = expected[index].require(Map[Any])?
    let start = value["start"]
    let time = if let Ok(n) = start.require(Float) { n } else { (start.require(Int)?).float() }
    assert found.start == time and found.text == value["text"].require(Str)?, f"group {index}"
    assert found.speaker_change == value["speakerChange"].require(Bool)?, f"group {index}"
    assert found.speaker == json.get(value, ["speaker"], null), f"group {index}"
  }
}
