use migration

if args.len() != 2 { eprint "Usage: initialize.xsh DIRECTORY bookmarks|likes"; exit 2 }
let kind = args[1].require(migration.Kind)
if kind is Err(_) { eprint "Expected bookmarks or likes"; exit 2 }
if let Err(e) = migration.initialize(fp"{args[0]}", kind?) {
  eprint (e.message)
  exit 1
}
