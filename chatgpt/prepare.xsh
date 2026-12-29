use history
use state

if args.len() != 2 { eprint "Usage: prepare.xsh ROOT ACCOUNT"; exit 2 }
let account = history.prepare(fp"{args[0]}", args[1])?
print (json.encode({outputDir: f"{account.dir}", checkpoint: state.encode(account.checkpoint)?})?)
