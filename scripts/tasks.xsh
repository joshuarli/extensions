use task_runner

let root = process.script_path()?.resolve()?.parent().parent()
let steps = [
  task_runner.command("native", ["xsh/run", "scripts/native.xsh"], network: true),
  task_runner.command("typecheck", ["pnpm", "run", "typecheck"]),
  task_runner.command("test", ["pnpm", "run", "test", @args[2..]], needs: ["typecheck"]),
  task_runner.command("lint", ["pnpm", "run", "lint"], needs: ["typecheck"]),
  task_runner.command("coverage", ["pnpm", "run", "test", "--coverage", @args[2..]]),
  task_runner.command("build", ["env", "NODE_ENV=development", "node", "scripts/build-extensions.mjs"], needs: ["typecheck"]),
  task_runner.command("bundle", ["env", "NODE_ENV=production", "node", "scripts/build-extensions.mjs"], needs: ["typecheck"]),
  task_runner.command("dist", ["xsh/run", "scripts/assets.xsh"], needs: ["bundle"]),
  task_runner.command("install", ["xsh/run", "scripts/install-extension.xsh"], needs: ["dist"], network: true),
  task_runner.command("bench", ["xsh/run", "scripts/bench.xsh", @args[2..]]),
  task_runner.command("bench-check", ["xsh/run", "scripts/bench.xsh", "--check", @args[2..]]),
  task_runner.command("bench-list", ["xsh/run", "scripts/bench.xsh", "--list"]),
  task_runner.Step(name: "clean", needs: [], resources: [], effects: [.Delete], action: .Remove(["./build", "./dist"])),
]
let catalog = task_runner.Catalog(steps:, tasks: [
  task_runner.Task(name: step.name, summary: f"run {step.name}", targets: [step.name]) for step in steps
])

let temp = root / ".work/tmp"
temp.mkdir(parents: true)?
let interrupted = fs.temp_sibling(temp / "buildlib-tasks")?
defer task_runner.reraise(interrupted)

on SIGHUP [fs, process, error] {
  interrupted.write("HUP")
  exit 129
}
on SIGINT [fs, process, error] {
  interrupted.write("INT")
  exit 130
}
on SIGQUIT [fs, process, error] {
  interrupted.write("QUIT")
  exit 131
}
on SIGTERM [fs, process, error] {
  interrupted.write("TERM")
  exit 143
}

proc apply(name: Str) {
  task_runner.execute(catalog, root, name)
}

exit task_runner.run_cli(catalog, root, if args.len() > 2 and args[0] == "run" and args[1] in ["test", "coverage", "bench", "bench-check"] { args[..2] } else { args }, apply)?
