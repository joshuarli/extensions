import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestParamsSchema, CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { operationTools, runResearchOperation } from "../../research-cli/src/operation-protocol.ts";

const server = new Server({ name: "dl-research", version: "0.1.0" }, { capabilities: { tools: {} } });

// The SDK still validates the call envelope. Keep the original arguments object so
// the registry can reject all unknown fields, including keys stripped by Zod records.
const ResearchCallRequest = CallToolRequestSchema.extend({
  params: CallToolRequestParamsSchema.omit({ arguments: true }).loose(),
});

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: operationTools }));
server.setRequestHandler(ResearchCallRequest, async ({ params }) => {
  const outcome = await runResearchOperation(params.name, params["arguments"] ?? {});
  if (!outcome.ok && outcome.error.code === "unknown-operation") {
    throw new McpError(ErrorCode.InvalidParams, outcome.error.message, outcome);
  }
  return {
    isError: !outcome.ok,
    structuredContent: outcome,
    content: [{ type: "text", text: JSON.stringify(outcome) }],
  };
});

await server.connect(new StdioServerTransport());
