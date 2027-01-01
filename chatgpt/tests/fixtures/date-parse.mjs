import { readFileSync } from "node:fs";

const forms = JSON.parse(readFileSync(0, "utf8"));
const parsed = forms.map((form) => {
  const ms = Date.parse(form);
  return Number.isFinite(ms) ? ms : null;
});
process.stdout.write(JSON.stringify(parsed) + "\n");
