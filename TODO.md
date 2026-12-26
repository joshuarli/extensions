Prefix: EXT
Next: 64

### EXT-60 · P3 · Remaining X and Apple Notes dependencies cross CLI and extension boundaries

- **Area:** Module boundaries
- **Where:** `x-client-core/src/client.ts`; `x-archive-cli/src/main.ts`; `x-discovery-cli/src/observe.ts`; `apple-notes-cli/src/import.ts`; `extension-tansu/src/client.ts` and `markdown.ts`.
- **Problem:** The three backend resolvers now live in their matching client-core packages, with compatibility reexports from the old CLI paths (#73, #85). The remaining X client imports credential capture and state helpers from x-archive-cli, X discovery imports its state writer, and x-archive-cli imports the discovery CLI. Apple Notes imports the Tansu client types and Markdown helpers from inside extension-tansu. The whole-tree import-direction guard is still missing.
- **Recommendation:** Finish moving the remaining shared X and Tansu/client helpers below their CLI and extension consumers, preserving existing credential/state and runtime contracts. Add the import-direction test that rejects a core package or lib importing CLI or extension packages.
- **Acceptance:** The import-direction test passes on the real tree and fails when a core package imports from a CLI or extension package; existing client and CLI behavior stays qualified.
- **Fix with:** api-surface-and-module-boundaries
- **Effort:** M
