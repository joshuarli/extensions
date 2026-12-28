proc stamp(source: Str, name: Str, value: Str) -> Result[Str, Error] {
  let prefix = f"export const {name} = \""
  let fields = [line for line in source.lines() if line.starts_with(prefix) and line.ends_with("\";")]
  if fields.len() != 1 { fail f"expected one {name} export" }
  source.replace(fields[0], with: f"{prefix}{value}\";")
}

if args.len() != 2 or !rx"^v[0-9]+\.[0-9]+\.[0-9]+$".matches(args[0]) or !rx"^[A-Fa-f0-9]{7,40}$".matches(args[1]) {
  eprint "usage: release.xsh vX.Y.Z COMMIT"
  exit 2
}
let root = process.script_path()?.resolve()?.parent().parent()
let identity = root / "extension-suite/src/identity.ts"
let versioned = stamp(identity.read_text()?, "suiteVersion", args[0][1..])?
identity.write_atomic(stamp(versioned, "suiteCommit", args[1].lower())?)?
let _ = process.run(process.command_argv("bootstrap/buildlib-tasks", ["bootstrap/buildlib-tasks", "scripts/tasks.xsh", "run", "dist"], cwd: root, accept: [0]))?
let name = f"extension-suite-{args[0]}.zip"
let output = root / name
if output.exists()? {
  eprint f"Refusing to update an existing archive: {name}"
  exit 1
}
let _ = process.run(process.command_argv("zip", ["zip", "-qr", output.display(), "extension-suite"], cwd: root / "dist", accept: [0]))?
let checksum = process.capture(process.command_argv("sha256sum", ["sha256sum", name], cwd: root, accept: [0]))?
(root / (name + ".sha256")).write_atomic(checksum.stdout)?
