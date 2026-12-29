use history
use state

type Run = {prior: Str, active: history.Listing, archived: history.Listing, stopped: Bool, details: history.Details}

if args.len() != 2 { eprint "Usage: summarize.xsh DIRECTORY ACCOUNT"; exit 2 }
let input = json.decode(io.stdin_text()?)?.require(Run)?
guard let prior = state.decode(input.prior) else { eprint "Invalid archive checkpoint."; exit 1 }
if prior.account_id != args[1] { eprint "The archive account changed."; exit 1 }
if input.active.pages < 0 or input.archived.pages < 0 { eprint "Invalid listing page count."; exit 1 }
let dir = fp"{args[0]}"
let summary = history.summarize(dir, prior, input.active, input.archived, input.stopped)?
history.publish_manifest(dir, summary, input.details)?
print (json.encode({total: summary.index.by_id.len(), archived: summary.archived, undecodable: summary.index.undecodable})?)
io.flush_stdout()
state.write(dir / "state.json", summary.next)?
