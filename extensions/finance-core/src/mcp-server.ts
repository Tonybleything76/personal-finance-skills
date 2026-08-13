#!/usr/bin/env node
/**
 * MCP server entry point for finance-core.
 *
 * This replaces the OpenClaw plugin registration in `index.ts`. Everything else
 * in this extension — the storage layer, the normalizers, the nine tool modules —
 * is imported unchanged. Only the host registration differs, because each tool
 * already exports the shape MCP wants: a name, a description, a JSON Schema, and
 * an async handler.
 *
 * Transport is stdio: the host spawns this file as a child process and talks to
 * it over pipes. There is no socket and no port, so nothing is exposed to the
 * network. The Tailscale/HTTP variant comes later and is a transport swap only.
 */

import { homedir } from "os"
import { join } from "path"

import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"

import { FinanceStore } from "./storage/store.js"
import {
  upsertSnapshotTool,
  getStateTool,
  getTransactionsTool,
  getNetWorthTool,
  detectAnomaliesTool,
  cashFlowSummaryTool,
  subscriptionTrackerTool,
  generateBriefTool,
  policyCheckTool,
} from "./tools/index.js"

// --- Configuration ---

/**
 * Where financial data lives on disk. Defaults outside the repo so a public
 * `git push` can never carry it. Note this data is currently PLAINTEXT JSON and
 * will contain SSNs once tax parsing runs — see the at-rest hardening task.
 */
const storageDir = process.env.FINANCE_STORAGE_DIR ?? join(homedir(), ".finance-data")

const anomalyThresholds = {
  largeTransactionMultiple: Number(process.env.FINANCE_LARGE_TXN_MULTIPLE ?? 3),
  balanceDropPercent: Number(process.env.FINANCE_BALANCE_DROP_PERCENT ?? 20),
}

// --- Tool Registry ---

interface ToolMeta {
  readonly name: string
  readonly description: string
  readonly input_schema: Record<string, unknown>
}

type ToolHandler = (input: unknown) => Promise<unknown>

const store = new FinanceStore(storageDir)

/**
 * Each entry pairs a tool's metadata with its bound handler. The tool modules
 * expose `createHandler(store)` so the store is injected once, here, rather than
 * being reached for globally inside each tool.
 */
const registry: ReadonlyArray<{ meta: ToolMeta; handler: ToolHandler }> = [
  { meta: upsertSnapshotTool, handler: upsertSnapshotTool.createHandler(store) },
  { meta: getStateTool, handler: getStateTool.createHandler(store) },
  { meta: getTransactionsTool, handler: getTransactionsTool.createHandler(store) },
  { meta: getNetWorthTool, handler: getNetWorthTool.createHandler(store) },
  { meta: detectAnomaliesTool, handler: detectAnomaliesTool.createHandler(store, anomalyThresholds) },
  { meta: cashFlowSummaryTool, handler: cashFlowSummaryTool.createHandler(store) },
  { meta: subscriptionTrackerTool, handler: subscriptionTrackerTool.createHandler(store) },
  { meta: generateBriefTool, handler: generateBriefTool.createHandler(store) },
  { meta: policyCheckTool, handler: policyCheckTool.createHandler(store) },
] as ReadonlyArray<{ meta: ToolMeta; handler: ToolHandler }>

const byName = new Map(registry.map((entry) => [entry.meta.name, entry]))

// --- Server ---

const server = new Server(
  { name: "finance-core", version: "1.0.0" },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: registry.map(({ meta }) => ({
    name: meta.name,
    description: meta.description,
    // The tool modules use snake_case `input_schema`; MCP expects `inputSchema`.
    // The schema itself is already valid JSON Schema, so this is a rename only.
    inputSchema: meta.input_schema,
  })),
}))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const entry = byName.get(request.params.name)
  if (!entry) {
    return {
      content: [{ type: "text" as const, text: `Unknown tool: ${request.params.name}` }],
      isError: true,
    }
  }

  try {
    const result = await entry.handler(request.params.arguments ?? {})
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    }
  } catch (error) {
    // Returned as content rather than thrown, so the model sees the failure and
    // can respond to it instead of the whole call dying at the transport layer.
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
  // stdout is the MCP channel — anything logged there corrupts the protocol.
  // Diagnostics must go to stderr.
  console.error(`finance-core MCP server ready — ${registry.length} tools, storage: ${storageDir}`)
}

main().catch((error) => {
  console.error("finance-core MCP server failed to start:", error)
  process.exit(1)
})
