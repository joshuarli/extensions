use metadata

test renders_shared_frontmatter { |ctx|
  let row = json.read(path.absolute(ctx.file)?.parent().parent() / "fixtures/render.json")?.require(Map[Any])?
  assert metadata.markdown(row["player"], row["source"].require(Str)?, row["language"].require(Str)?, row["transcript"].require(Str)?)? == row["markdown"].require(Str)?
}
