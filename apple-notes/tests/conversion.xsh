use note
use stdlib.html

type Example = {source: Str, images: List[Str], markdown: Str}

test matches_reference_converter {
  let reference = run.text node tests/html.mjs
  for example in json.decode(reference)?.require(List[Example])? {
    let tree = html.fragment(example.source)
    assert note.image_sources(tree) == example.images, example.source
    var embeds = {src: f"![]({src})" for src in example.images}
    let actual = note.note_markdown(tree, "Title", embeds)?
    assert actual == example.markdown, f"{example.source}\nexpected {example.markdown}\nreceived {actual}"
  }
}
