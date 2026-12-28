let root = process.script_path()?.resolve()?.parent().parent()
let policy = json.read(root / "host-policy.json")?.require(Map[Str])?
let tracked = process.capture(process.command_argv("git", ["git", "ls-files", "-z"], cwd: root, accept: [0]))?.stdout.decode_lossy().split("\0")
let scripts = process.capture(process.command_argv("git", ["git", "grep", "--cached", "-Ilz", "^#!"], cwd: root, accept: [0, 1]))?.stdout.decode_lossy().split("\0")
var errors: List[Str] = []
for file in tracked {
  if file == "" or file.ends_with(".xsh") { continue }
  if file in scripts or rx"(^|/)(gnumakefile|makefile)(\..*)?$|\.(mk|[mc]?[jt]sx?|py[w3]?|[a-z]*sh|fish)$".matches(file.lower()) {
    if file not in policy { errors += [f"unclassified host language: {file}"] }
  }
}
for file in policy.keys() {
  let reason = policy.get(file)?
  if file not in tracked or !rx"^(browser|test|adapter|bootstrap|pending): .+".matches(reason) {
    errors += [f"stale or unjustified exception: {file}"]
  }
}
let lock = (root / "xsh/runtime.lock").read_text()?
if !(root / "bootstrap/buildlib-tasks.lock").read_text()?.starts_with(lock) {
  errors += ["Buildlib runtime differs from xsh/runtime.lock"]
}
for detail in errors { eprint $detail }
if !errors.is_empty() { exit 1 }
print f"Checked {policy.len()} language exceptions"
