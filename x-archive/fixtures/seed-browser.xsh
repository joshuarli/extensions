use seed

let root = process.script_path()?.resolve()?.parent().parent().parent()
let report = seed.seed_from_helium(root, args[0], "42", state_dir: fp"{args[1]}")?
print (json.encode(report)?)
