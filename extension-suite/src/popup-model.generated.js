const f0 = (p0) => ((p0 === "") ? "Not active" : (p0 === "on") ? "On for this tab" : "Off for this tab");
export { f0 as "arc_state" };
const f1 = (p0) => ((p0 === "on") ? "Disable right-click" : "Enable right-click");
export { f1 as "arc_toggle" };
const f2 = (p0) => (p0.startsWith("http:") || p0.startsWith("https:"));
export { f2 as "tansu_url" };
