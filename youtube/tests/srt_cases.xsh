use srt

test formats_shared_cues { |ctx|
  let cases = json.read(path.absolute(ctx.file)?.parent().parent() / "fixtures/srt.json")?.require(List[Any])?
  for item in cases {
    let row = item.require(Map[Any])?
    let entries = row["segments"].require(List[Any])?
    let segments: List[srt.Segment] = collect {
      for entry in entries {
        let segment = entry.require(Map[Any])?
        yield srt.Segment(start: segment["start"].require(Float)?, text: segment["text"].require(Str)?)
      }
    }
    assert srt.build(segments)? == row["expected"].require(Str)?
  }
}
