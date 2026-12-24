import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [version, commit] = process.argv.slice(2);
if (version === undefined || commit === undefined) {
  process.stderr.write("usage: node scripts/release-version.mjs <X.Y.Z> <commit-sha>\n");
  process.exit(2);
}
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  process.stderr.write("invalid version (want X.Y.Z): " + version + "\n");
  process.exit(2);
}
if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
  process.stderr.write("invalid commit sha: " + commit + "\n");
  process.exit(2);
}

const identityPath = join(dirname(fileURLToPath(import.meta.url)), "..", "extension-suite", "src", "identity.ts");
const source = readFileSync(identityPath, "utf8");

function stamp(text, name, value) {
  const pattern = new RegExp("^(export const " + name + " = \")[^\"]*(\";)$", "m");
  if (!pattern.test(text)) throw new Error("identity.ts does not contain exactly one " + name + " export to stamp");
  return text.replace(pattern, "$1" + value + "$2");
}

writeFileSync(identityPath, stamp(stamp(source, "suiteVersion", version), "suiteCommit", commit.toLowerCase()));
process.stdout.write("stamped suiteVersion=" + version + " suiteCommit=" + commit.toLowerCase() + "\n");
