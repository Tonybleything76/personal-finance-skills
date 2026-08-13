#!/usr/bin/env node
/**
 * MCP server entry point for tax-engine.
 *
 * Replaces the OpenClaw plugin registration in `index.ts`. The tool catalogue
 * lives in tool-registry.ts so it can be tested without a transport; this file
 * is wiring plus two cross-cutting guards.
 *
 * tax-engine is the one extension with no credentials and no network calls.
 * Every handler is a pure function of its input, which is what makes the
 * arithmetic auditable — and what makes the constants, rather than the code,
 * the thing most likely to be wrong.
 *
 * Transport is stdio: the host spawns this file and talks over pipes.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"

import { TAX_TOOLS } from "./tool-registry.js"
import { assertSupportedTaxYear, SUPPORTED_TAX_YEAR } from "./calculators/tax-brackets.js"

const byName = new Map(TAX_TOOLS.map((tool) => [tool.name, tool]))

const server = new Server(
  { name: "tax-engine", version: "0.1.0" },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TAX_TOOLS.map(({ name, description, input_schema }) => ({
    name,
    description,
    inputSchema: input_schema,
  })),
}))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const tool = byName.get(request.params.name)
  if (!tool) {
    return {
      content: [{ type: "text" as const, text: `Unknown tool: ${request.params.name}` }],
      isError: true,
    }
  }

  const args = (request.params.arguments ?? {}) as Record<string, unknown>

  try {
    // Checked here rather than in each of the twenty-three handlers. Nothing in
    // this engine selects constants by year, so a mismatched taxYear would be
    // answered with SUPPORTED_TAX_YEAR figures under the requested year's
    // label — wrong in a way that looks entirely reasonable.
    assertSupportedTaxYear(args.taxYear)

    const result = tool.handler(args)
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      content: [{ type: "text" as const, text: `Tool ${request.params.name} failed: ${message}` }],
      isError: true,
    }
  }
})

async function main(): Promise<void> {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // stdout is the MCP channel — logging there corrupts the protocol.
  console.error(
    `tax-engine MCP server ready — ${TAX_TOOLS.length} tools, ` +
    `tax year ${SUPPORTED_TAX_YEAR} only. Estimates, not filing advice.`
  )
}

main().catch((error) => {
  console.error("tax-engine MCP server failed to start:", error)
  process.exit(1)
})
