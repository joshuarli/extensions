##! Run the social lists batch through the TypeScript host until the native runner replaces it.

use command

let folder = process.script_path()?.resolve()?.parent()
let root = folder.parent()
let _ = command.usage((folder / "usage.txt").read_text()?)
let node = process.which("node")?
let host = root / "x-archive-cli/src/main.ts"
unix.exec(process.command_argv(node, [node.display(), host.display(), args[0]]))?
