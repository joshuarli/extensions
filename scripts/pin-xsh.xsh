##! Refresh the shared runtime, checker and Buildlib runtime rows from one XSH release.

type Asset = {name: Str, url: Str, state: Str, digest: Str?, size: Int}
type Release = {tagName: Str, assets: List[Asset]}

pure rows(release: Release, revision: Str, product: Str) -> Result[Str, Error] {
  let lines: List[Str] = collect {
    for target in ["aarch64-apple-darwin", "aarch64-unknown-linux-musl", "x86_64-unknown-linux-musl"] {
      let suffix = target.replace("-unknown-", with: "-")
      let name = f"{product}-{release.tagName}-{suffix}"
      let matches = [asset for asset in release.assets if asset.name == name]
      guard matches.len() == 1 else { fail f"Expected one {name} release asset." }
      let asset = matches[0]
      let url = f"https://github.com/laputa-systems/xsh/releases/download/{release.tagName}/{name}"
      let digest = asset.digest ?? ""
      guard asset.url == url and asset.state == "uploaded" and asset.size > 0 and rx"^sha256:[a-f0-9]{64}$".matches(digest) else {
        fail f"Invalid release metadata for {name}."
      }
      yield f"{target} {url} {asset.size} {digest[7..]} {revision}\n"
    }
  }
  lines.join("")
}

if args.len() != 1 or !rx"^[0-9a-f]{40}$".matches(args[0]) {
  eprint "usage: xsh/run scripts/pin-xsh.xsh XSH_COMMIT"
  exit 2
}
let revision = args[0]
let tag = f"release-{revision}"
let raw = run.text gh release view $tag -R laputa-systems/xsh --json tagName,assets
let release = json.decode(raw)?.require(Release)?
guard release.tagName == tag else { eprint f"Expected release {tag}."; exit 1 }
let runtime = rows(release, revision, "xsh")?
let checker = rows(release, revision, "xsht")?
let root = process.script_path()?.resolve()?.parent().parent()
let lock = root / "xsh/runtime.lock"
let tools = root / "bootstrap/buildlib-tasks.lock"
let previous = lock.read_text()?
let tasks = tools.read_text()?
guard previous != "" and tasks.starts_with(previous) else { eprint "The Buildlib and XSH pins differ."; exit 1 }
let updated = runtime + tasks[previous.count_chars()..]
(root / "bootstrap/xsht-runtime.lock").write_atomic(checker)
tools.write_atomic(updated)
lock.write_atomic(runtime)
