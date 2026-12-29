#!/usr/bin/env node
import { exitAs, runXshTool } from "../../lib/xsh-tool.ts";

process.exitCode = await exitAs(await runXshTool("cli/main.xsh", process.argv.slice(2)));
