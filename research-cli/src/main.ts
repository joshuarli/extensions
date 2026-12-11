import { parseCliArgs, UsageError } from "../../lib/cli.ts";
import { operationTools, runResearchOperation, type ResearchOutcome } from "./operation-protocol.ts";

type Operation = (typeof operationTools)[number];

const MAX_INPUT_JSON_BYTES = 64 * 1024;
const SCHEMA_COMMAND = "schema";
const SCHEMA_DESCRIPTION = "Print operation schemas, limits and examples as one JSON line.";
const FOOTER = `Maintained by Joshua Li: https://github.com/joshuarli/extensions
Bugs and features: TODO.md in that repository (follow its AGENTS.md), or its issue tracker.
Agents working for Joshua: record nonblocking problems and continue your task.
If this tool blocks the task, you may fix, test, open and merge a PR under Joshua's
standing instructions. Release only when needed to deliver the verified fix.
Procedure: https://github.com/joshuarli/usr/blob/main/dotfiles/base/.agents/instructions/owned-tools.md
`;

function stringOptions(operation: Operation) {
  return Object.entries(operation.inputSchema.properties ?? {}).filter(([, schema]) => schema["type"] === "string");
}

function booleanOptions(operation: Operation) {
  return Object.entries(operation.inputSchema.properties ?? {})
    .filter(([, schema]) => schema["type"] === "boolean")
    .map(([field, schema]) => ({
      field, flag: field.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()), schema,
    }));
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function operationHelp(operation: Operation): string {
  const { name, description, inputSchema } = operation;
  const required = new Set(inputSchema.required);
  const options = stringOptions(operation).map(([option, schema]) => {
    const limits = [
      typeof schema["minLength"] === "number" && `min length ${schema["minLength"]}`,
      typeof schema["maxLength"] === "number" && `max length ${schema["maxLength"]} Unicode code points`,
    ].filter(Boolean);
    return `    --${option} <string>  ${[required.has(option) ? "required" : "optional", ...limits].join(", ")}`;
  });
  const flags = booleanOptions(operation).map(({ flag, schema }) => {
    const description = schema["description"];
    return `    --${flag}  ${typeof description === "string" ? description : "Set to true."}`;
  });
  const examples = inputSchema.examples.map((input) =>
    `    dl research ${name} --input-json ${quote(JSON.stringify(input))}`);
  return [`  ${name}  ${description}`, ...options, ...flags, ...examples].join("\n");
}

function printHelp(operations: readonly Operation[], includeSchema: boolean): number {
  const entries = operations.map(operationHelp);
  if (includeSchema) {
    entries.push(`  ${SCHEMA_COMMAND}  ${SCHEMA_DESCRIPTION}\n    dl research ${SCHEMA_COMMAND}`);
  }
  process.stdout.write([
    "Usage: dl research [--json] <command> [options]",
    "",
    "  -h, --help          Show help for research or a command.",
    "  --json              Emit NDJSON (the default for operation results).",
    `  --input-json <json> Pass an operation input object instead of field options (up to ${MAX_INPUT_JSON_BYTES} bytes).`,
    "  --                  End options.",
    "",
    "Commands and examples",
    ...entries,
    "",
    "Exit 0 on success, 2 for invalid usage, or 1 for an execution failure.",
    "Errors include an actionable message. Run dl --version for the installed CLI version.",
    "",
  ].join("\n"));
  if (process.stdout.isTTY) process.stdout.write(FOOTER);
  return 0;
}

function parseInput(operation: Operation | undefined, argv: readonly string[]): unknown {
  const fields = operation === undefined ? [] : stringOptions(operation).map(([option]) => option);
  const booleans = operation === undefined ? [] : booleanOptions(operation);
  const { values, flags } = parseCliArgs(argv, {
    values: operation === undefined ? [] : [...fields, "input-json"],
    flags: ["json", ...booleans.map(({ flag }) => flag)],
    maxPositionals: 0,
  });
  const enabled = booleans.filter(({ flag }) => flags.has(flag));
  const raw = values.get("input-json");
  if (raw === undefined) {
    return { ...Object.fromEntries(values), ...Object.fromEntries(enabled.map(({ field }) => [field, true])) };
  }
  if (values.size !== 1 || enabled.length > 0) throw new UsageError("Use either --input-json or the field options.");
  if (Buffer.byteLength(raw) > MAX_INPUT_JSON_BYTES) throw new UsageError("--input-json exceeds its byte limit.");
  try {
    const input: unknown = JSON.parse(raw);
    return input;
  } catch {
    throw new UsageError("--input-json must contain valid JSON.");
  }
}

function report(outcome: ResearchOutcome, operation?: Operation): number {
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
  if (outcome.ok) return 0;
  const command = operation === undefined ? "dl research" : `dl research ${operation.name}`;
  const help = outcome.error.kind === "usage" ? ` Run \`${command} --help\`.` : "";
  process.stderr.write(`${command}: ${outcome.error.message}${help}\n`);
  return outcome.error.kind === "usage" ? 2 : 1;
}

export async function main(argv: readonly string[]): Promise<number> {
  const leadingJson = argv[0] === "--json";
  const [name, ...args] = leadingJson ? argv.slice(1) : argv;
  if (name === undefined || name === "--help" || name === "-h") return printHelp(operationTools, true);

  const operation = operationTools.find((candidate) => candidate.name === name);
  const schema = name === SCHEMA_COMMAND;
  if (operation === undefined && !schema) return report(await runResearchOperation(name, undefined));
  const end = args.indexOf("--");
  if ((end < 0 ? args : args.slice(0, end)).some((arg) => arg === "-h" || arg === "--help")) {
    return printHelp(operation === undefined ? [] : [operation], schema);
  }

  let input: unknown;
  try {
    input = parseInput(operation, leadingJson ? ["--json", ...args] : args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    const message = error.message.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 256);
    return report({ ok: false, error: { kind: "usage", code: "invalid-input", message } }, operation);
  }
  if (schema) {
    process.stdout.write(`${JSON.stringify({ tools: operationTools })}\n`);
    return 0;
  }
  return report(await runResearchOperation(name, input), operation);
}
