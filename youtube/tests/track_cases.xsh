use tracks

test chooses_shared_tracks { |ctx|
  let cases = json.read(path.absolute(ctx.file)?.parent().parent() / "fixtures/tracks.json")?.require(List[Any])?
  for item in cases {
    let row = item.require(Map[Any])?
    let language = row["language"].require(Str) ?? null
    let actual = tracks.pick(row["player"], language)
    let expected = row["expected"]
    if expected == null { assert actual == null } else {
      let value = expected.require(Map[Any])?
      assert actual != null
      assert actual.languageCode == value["languageCode"].require(Str)?
      assert actual.kind == (json.get(value, ["kind"], null).require(Str) ?? null)
      assert actual.baseUrl == (json.get(value, ["baseUrl"], null).require(Str) ?? null)
    }
  }
}
