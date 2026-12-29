##! Prepare a discovery database before the collection host opens it.

use database

if args.len() != 1 { eprint "Usage: initialize.xsh DATABASE"; exit 2 }
if args[0] in ["", ":memory:"] {
  print (database.schema())
} else if let Err(e) = database.initialize(fp"{args[0]}") {
  eprint (e.message)
  exit 1
}
