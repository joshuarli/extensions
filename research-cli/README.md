# Research packets

`dl research` and the research MCP server operate on the same local packet directories. Each resolves relative paths from its own working directory. Use an absolute packet path when switching between hosts with different working directories.

```sh
pnpm dl research init --directory ./packet --question "How did bzip2's file format evolve?"
pnpm dl research status --directory ./packet
pnpm dl research schema
```

`init` requires an existing parent and creates a new packet. `status` reopens it read-only. Each command accepts field options or an object passed through `--input-json`. Help and schema discovery work offline. For machine consumers, invoke `node cli/src/cli.ts research …` directly to omit the package-manager banner.

The operation schemas count directory and question lengths in Unicode code points. The host filesystem still applies its own limits to the resolved path and its components. A path rejected by the filesystem is an execution error. The CLI also applies a byte limit to the raw `--input-json` argument.

An operation writes one JSON line to stdout, including on failure. Success contains `ok: true` and `result`. Failure contains `ok: false` and `error` with `kind`, `code`, and `message`. Diagnostics go to stderr.

| Exit | Meaning | Next action |
| --- | --- | --- |
| 0 | Success | Use the returned result. |
| 2 | Usage error | Check command help or `schema`, correct the input, then retry. |
| 1 | Execution error | Use `error.code` and `error.message` to resolve the error before retrying. |

Launch MCP with `node /absolute/path/to/extensions/research-mcp/src/stdio.ts` directly from the MCP host. Configure its working directory or pass absolute packet paths. It exposes `init` and `status` and returns the same object in `structuredContent`. An unknown tool returns a JSON-RPC error with the normalized outcome in error data. Both entry points need the pinned repository dependencies installed. Packet operations require no browser, credentials, or network.
