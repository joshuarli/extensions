use metadata

test renders_shared_frontmatter { |ctx|
  let row = json.read(path.absolute(ctx.file)?.parent().parent() / "fixtures/render.json")?.require(Map[Any])?
  assert metadata.markdown(metadata.details(row["player"], row["source"].require()?, row["language"].require(Str)?), row["transcript"].require()?)? == row["markdown"].require(Str)?
}
