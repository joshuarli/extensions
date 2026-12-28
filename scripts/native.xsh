let root = process.script_path()?.resolve()?.parent().parent()
let bootstrap = root / "bootstrap/xsh-products"
let temp = root / ".work/tmp"
temp.mkdir(parents: true)?
let products = process.capture(process.command_argv("sh", ["sh", bootstrap.display(), (temp / "products.json").display()], accept: [0]))?.stdout.decode_lossy().lines()
if products.len() != 2 or !products[0].starts_with("XSH=") or !products[1].starts_with("XSHT=") { exit 1 }
let runtime = products[0][4..]
let checker = products[1][5..]
let files = process.capture(process.command_argv("git", ["git", "ls-files", "--", "*/xsht-config.ini"], cwd: root, accept: [0]))?.stdout.decode_lossy().lines()
if files.is_empty() { exit 1 }
for file in files {
  let dir = (root / file).parent()
  print --flush f"Testing {dir.display()}"
  let _ = process.run(process.command_argv(checker, [checker, "test", "."], cwd: dir, env: {DL_XSH: runtime, XSH_MODULE_PATH: ""}, accept: [0]))?
}
