import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseSync, Visitor, type ESTree } from "vite";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../..");

function moduleEdges(filename: string, sourceText: string): string[] {
  const parsed = parseSync(filename, sourceText);
  if (parsed.errors.length > 0) throw new Error(`${filename}: ${parsed.errors.map((error) => error.message).join("; ")}`);
  const edges = new Set<string>();
  const note = (source: ESTree.Node | null | undefined): void => {
    if (source?.type === "Literal" && typeof source.value === "string") {
      edges.add(source.value);
    } else if (source?.type === "TemplateLiteral" && source.expressions.length === 0) {
      const text = source.quasis[0]?.value.cooked;
      if (typeof text === "string") edges.add(text);
    }
  };
  new Visitor({
    ImportDeclaration: (node) => note(node.source),
    ExportNamedDeclaration: (node) => note(node.source),
    ExportAllDeclaration: (node) => note(node.source),
    ImportExpression: (node) => note(node.source),
    TSImportType: (node) => note(node.source),
  }).visit(parsed.program);
  return [...edges];
}

function forbiddenEdges(root: string, filename: string, source: string): string[] {
  return moduleEdges(filename, source).filter((specifier) => {
    if (!specifier.startsWith(".") && !isAbsolute(specifier)) return false;
    const [targetPackage] = relative(root, resolve(dirname(filename), specifier)).split(sep);
    return targetPackage === "cli" || targetPackage === "oedo-researcher"
      || targetPackage?.endsWith("-cli") === true || targetPackage?.startsWith("extension-") === true;
  });
}

function productionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "test" || entry.name === "node_modules") return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return productionFiles(path);
    return entry.isFile() && /\.[cm]?[jt]sx?$/u.test(path) && !/\.test\.[cm]?[jt]sx?$/u.test(path) ? [path] : [];
  });
}

describe("production module direction", () => {
  it("rejects actual forbidden imports, reexports and literal dynamic/type imports but not comments or strings", () => {
    const filename = join(repositoryRoot, "example-core", "src", "client.ts");
    const source = [
      'import type { Input } from "../../other-cli/src/args.ts";',
      'export { action } from "../../extension-demo/src/action.ts";',
      'export * from "../../cli/src/main.ts";',
      'const value = import("../../extension-suite/src/action.ts");',
      'type Result = import("../../oedo-researcher/src/result.ts").Result;',
      'const other = import(`../../onefile-cli/src/save.ts`);',
      'import type { Core } from "../../other-core/src/types.ts";',
      'import { helper } from "../../lib/helper.ts";',
      '// import "../../fake-cli/src/no.ts";',
      'const text = "import ../../another-cli/src/no.ts";',
    ].join("\n");
    expect(forbiddenEdges(repositoryRoot, filename, source)).toEqual([
      "../../other-cli/src/args.ts",
      "../../extension-demo/src/action.ts",
      "../../cli/src/main.ts",
      "../../extension-suite/src/action.ts",
      "../../oedo-researcher/src/result.ts",
      "../../onefile-cli/src/save.ts",
    ]);
  });

  it("keeps production core packages and lib below CLI and extension consumers", () => {
    const dirs = [
      join(repositoryRoot, "lib"),
      ...readdirSync(repositoryRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.endsWith("-core"))
        .map((entry) => join(repositoryRoot, entry.name, "src")),
    ];
    const violations = dirs.flatMap(productionFiles).flatMap((filename) =>
      forbiddenEdges(repositoryRoot, filename, readFileSync(filename, "utf8"))
        .map((specifier) => `${relative(repositoryRoot, filename)} → ${specifier}`));
    expect(violations).toEqual([]);
  });
});
