use layout

proc dispatch(words: List[Str]) -> Result[Unit, Error] {
  let root = fp"{words[0]}"
  let handle = words[1]
  if words[2] == "migrate" {
    print (json.encode(layout.migrate(root, handle)?)?)
  } else {
    let folder = layout.folder(root, handle, words[2].require(layout.Kind)?, words[3].parse_int()?)?
    print (json.encode(folder)?)
  }
  Ok(())
}

if args.len() < 3 or (args[2] != "migrate" and args.len() != 4) { eprint "Usage: folders.xsh ROOT HANDLE ACTION [MILLISECONDS]"; exit 2 }
if let Err(e) = dispatch(args) { eprint (e.message); exit 1 }
