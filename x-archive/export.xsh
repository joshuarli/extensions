##! Stream the cumulative export from one read-only collection snapshot.

use assemble
use migration
use store

proc emit(path: Path, kind: migration.Kind, user_id: Str, exported_at: Str) -> Result[Unit, Error] {
  if !path.is_file()? { fail "Expected a regular archive database" }
  let snapshot = store.read(path)?
  match kind {
    migration.Bookmarks => {
      let archive = assemble.bookmarks(snapshot, user_id, exported_at, defer_unsupported: true)?
      print (json.encode({export_metadata: archive.export_metadata, folders: archive.folders})?)
      for post in archive.bookmarks { print (json.encode(post)?) }
    }
    migration.Likes => {
      let archive = assemble.likes(snapshot, user_id, exported_at, defer_unsupported: true)?
      print (json.encode({export_metadata: archive.export_metadata})?)
      for post in archive.likes { print (json.encode(post)?) }
    }
  }
  Ok(())
}

if args.len() != 4 { eprint "Usage: export.xsh DATABASE KIND USER_ID EXPORTED_AT"; exit 2 }
if let Err(e) = emit(fp"{args[0]}", args[1].require(migration.Kind)?, args[2], args[3]) {
  eprint (e.message)
  exit 1
}
