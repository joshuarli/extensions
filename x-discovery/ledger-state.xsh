##! Inspect or update saved local status without contacting the service.

use ledger

type Update = {author: Str, at: Str?}

proc dispatch(file: Path) -> Result[Unit, Error] {
  let request = json.decode(io.stdin_text()?)?
  if request == null {
    print (json.encode(ledger.followed(file)?)?)
  } else {
    let _ = json.get(request, ["at"])?
    let change = request.require(Update)?
    print (ledger.set_status(file, change.author, change.at)?)
  }
  Ok(())
}

if args.len() != 1 { eprint "Usage: ledger-state.xsh LEDGER"; exit 2 }
if let Err(e) = dispatch(fp"{args[0]}") {
  if e is ledger.Input.Unreadable { exit 4 }
  eprint (e.message)
  exit 1
}
