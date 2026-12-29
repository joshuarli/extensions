use chapters

test extracts_shared_chapters { |ctx|
  let row = json.read(path.absolute(ctx.file)?.parent().parent() / "fixtures/render.json")?.require(Map[Any])?
  let result = chapters.extract(row["chapters"])
  let expected = row["expectedChapters"].require(List[Any])?
  assert result.len() == expected.len()
  for index, chapter in result {
    let value = expected[index].require(Map[Any])?
    assert chapter.title == value["title"].require(Str)? and chapter.start == value["start"].require(Float)?
  }
}
