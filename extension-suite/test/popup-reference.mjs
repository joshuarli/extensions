import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { arc_state, arc_toggle, tansu_url } from "../src/popup-model.generated.js";

const inputs = JSON.parse(readFileSync(0, "utf8"));
const actual = inputs.map((value) => ({
  state: arc_state(value),
  toggle: arc_toggle(value),
  save: tansu_url(value),
}));
assert.deepEqual(actual, inputs.map((value) => ({
  state: value === "" ? "Not active" : value === "on" ? "On for this tab" : "Off for this tab",
  toggle: value === "on" ? "Disable right-click" : "Enable right-click",
  save: /^https?:/u.test(value),
})));
process.stdout.write(JSON.stringify(actual));
