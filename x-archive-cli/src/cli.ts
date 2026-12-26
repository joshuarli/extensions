import { main } from "../../cli/src/x.ts";

process.exitCode = await main(process.argv.slice(2));
