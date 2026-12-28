let root = process.script_path()?.resolve()?.parent().parent()
let suite = root / "dist/extension-suite"
let output = root / "lib/generated/assets.ts"
var names: List[Str] = []
for entry in fs.walk(suite, gitignore: false, hidden: true)? {
  if entry.kind == "file" { names += [entry.path.relative_to(suite).display()] }
}
var lines = ["export const EXTENSION_FILES: readonly (readonly [string, string])[] = ["]
for name in names |> sort() |> collect() {
  let data = (suite / name).read_bytes()?.base64()
  lines += [f"  [{json.encode(name)?}, \"{data}\"],"]
}
lines += ["];"]
for kind in ["capture", "loader"] {
  let source = (suite / f"inject/onefile/{kind}.js").read_text()?
  lines += [f"export const ONEFILE_{kind.upper()}_SOURCE = {json.encode(source, ensure_ascii: false)?};"]
}
let content = lines.join("\n") + "\n"
if args == ["--check"] {
  if !(output.exists()?) or output.read_text()? != content {
    eprint "lib/generated/assets.ts is stale"
    exit 1
  }
  print "Embedded runtime assets are current"
} else if args.is_empty() {
  output.parent().mkdir(parents: true)?
  output.write_atomic(content)?
  print f"Generated lib/generated/assets.ts with {names.len()} extension files"
} else {
  eprint "usage: assets.xsh [--check]"
  exit 2
}
