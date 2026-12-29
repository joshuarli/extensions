import { readFileSync } from "node:fs";
import { parseArgs } from "../../apple-notes-cli/reference/args.ts";

const cases = JSON.parse(readFileSync(new URL("arguments.json", import.meta.url), "utf8"));
for (const item of cases) {
  let kind = null;
  let error = null;
  try {
    kind = parseArgs(item.argv).kind;
  } catch (cause) {
    error = cause.message;
  }
  if (kind !== item.kind || error !== item.error) {
    throw new Error(JSON.stringify({ item, kind, error }));
  }
}
console.log(`${cases.length} reference cases passed`);
