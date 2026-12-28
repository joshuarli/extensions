use captions

test parses_shared_caption_formats { |ctx|
  let cases = json.read(path.absolute(ctx.file)?.parent().parent() / "fixtures/captions.json")?.require(List[Any])?
  for item in cases {
    let row = item.require(Map[Any])?
    let actual = captions.parse(row["xml"].require(Str)?)?
    let expected = row["expected"].require(List[Any])?
    assert actual.len() == expected.len()
    for index, segment in actual {
      let value = expected[index].require(Map[Any])?
      assert segment.start == value["start"].require(Float)? and segment.text == value["text"].require(Str)?
    }
  }
}
