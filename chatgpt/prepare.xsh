use history
use state

if args.len() != 3 { eprint "Usage: prepare.xsh ROOT EXPECTED CURRENT"; exit 2 }
let account = history.prepare(fp"{args[0]}", args[1], args[2])?
print (json.encode({outputDir: f"{account.dir}", checkpoint: state.encode(account.checkpoint)?})?)
