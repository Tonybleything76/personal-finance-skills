#!/usr/bin/env node
/**
 * MCP server entry point for alpaca-trading.
 *
 * Replaces the OpenClaw plugin registration in `index.ts`. The ten tool modules
 * are imported unchanged; registration, credential handling, and the
 * environment banner differ.
 *
 * This is the only extension in the project that can move money. Two of its
 * ten tools write — alpaca_create_order submits to a brokerage and
 * alpaca_cancel_order withdraws a pending one — and which account they reach
 * is decided by a single environment variable. The defaults are therefore the
 * harmless ones: paper unless told otherwise, and live refuses to start
 * without a stated order ceiling (see config.ts).
 *
 * Transport is stdio: the host spawns this file and talks over pipes.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"

import { buildConfig, describeConfig, resolveEnv } from "./config.js"
import type { AlpacaConfig } from "./types.js"

import { getAccountTool } from "./tools/get-account.js"
import { listPositionsTool } from "./tools/list-positions.js"
import { getPositionTool } from "./tools/get-position.js"
import { listOrdersTool } from "./tools/list-orders.js"
import { createOrderTool } from "./tools/create-order.js"
import { cancelOrderTool } from "./tools/cancel-order.js"
import { portfolioHistoryTool } from "./tools/portfolio-history.js"
import { getAssetsTool } from "./tools/get-assets.js"
import { marketDataTool } from "./tools/market-data.js"
import { clockTool } from "./tools/clock.js"

interface ToolDef {
  readonly name: string
  readonly description: string
  readonly input_schema: Record<string, unknown>
  readonly handler: (input: any, context: { config: AlpacaConfig }) => Promise<unknown>
}

/** Tools that submit or withdraw orders. Everything else only reads. */
const WRITE_TOOLS = new Set(["alpaca_create_order", "alpaca_cancel_order"])

const ALL_TOOLS: ReadonlyArray<ToolDef> = [
  getAccountTool,
  listPositionsTool,
  getPositionTool,
  listOrdersTool,
  createOrderTool,
  cancelOrderTool,
  portfolioHistoryTool,
  getAssetsTool,
  marketDataTool,
  clockTool,
]

/**
 * ALPACA_READ_ONLY=true withholds the two writing tools entirely.
 *
 * Withholding beats refusing at call time: a tool the host never learns about
 * cannot be attempted, described, or reasoned about as available. This is the
 * setting for any host that runs unattended.
 */
const READ_ONLY = process.env.ALPACA_READ_ONLY === "true"

const registry = READ_ONLY ? ALL_TOOLS.filter((t) => !WRITE_TOOLS.has(t.name)) : ALL_TOOLS

const byName = new Map(registry.map((tool) => [tool.name, tool]))

/**
 * Built lazily and cached.
 *
 * Lazy so a missing credential or a bad ALPACA_ENV surfaces as a tool error
 * naming the problem, rather than killing the process before the host finishes
 * its handshake and leaving only "failed to connect".
 */
let configCache: AlpacaConfig | null = null

function getConfig(): AlpacaConfig {
  if (configCache) return configCache
  configCache = buildConfig({
    env: process.env.ALPACA_ENV,
    maxOrderQty: process.env.ALPACA_MAX_ORDER_QTY,
    maxOrderNotional: process.env.ALPACA_MAX_ORDER_NOTIONAL,
  })
  return configCache
}

const server = new Server(
  { name: "alpaca-trading", version: "0.1.0" },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: registry.map(({ name, description, input_schema }) => ({
    name,
    // The environment is stated on the writing tools themselves. A description
    // that says "submits an order" without saying whose money is an incomplete
    // description of what the tool does.
    description: WRITE_TOOLS.has(name) ? `${description}. Trades against ${envLabel()}.` : description,
    inputSchema: input_schema,
  })),
}))

/**
 * Read the environment without forcing full config resolution, so tools/list
 * still works when credentials are missing.
 *
 * Goes through resolveEnv rather than comparing to "live" directly: a value
 * like "Live" is neither environment, and describing it as paper would be a
 * reassuring answer to a question that has not actually been settled.
 */
function envLabel(): string {
  try {
    return resolveEnv(process.env.ALPACA_ENV) === "live"
      ? "the LIVE brokerage account (real money)"
      : "the paper trading account (simulated money)"
  } catch {
    return `no valid account — ALPACA_ENV="${process.env.ALPACA_ENV}" is not a recognised environment, so this tool cannot run`
  }
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const tool = byName.get(request.params.name)
  if (!tool) {
    const withheld = WRITE_TOOLS.has(request.params.name) && READ_ONLY
    return {
      content: [
        {
          type: "text" as const,
          text: withheld
            ? `${request.params.name} is not available: this server runs with ALPACA_READ_ONLY=true.`
            : `Unknown tool: ${request.params.name}`,
        },
      ],
      isError: true,
    }
  }

  try {
    const result = await tool.handler(request.params.arguments ?? {}, { config: getConfig() })
    const isError =
      typeof result === "object" &&
      result !== null &&
      (result as { success?: boolean }).success === false
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
      ...(isError ? { isError: true } : {}),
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

  // Describing the environment needs the config, which needs credentials. If
  // they are absent the server still starts — the banner just says so, and the
  // first tool call reports the specific missing credential.
  let mode: string
  try {
    mode = describeConfig(getConfig())
  } catch (error) {
    mode = `not configured — ${error instanceof Error ? error.message : String(error)}`
  }

  // stdout is the MCP channel — logging there corrupts the protocol.
  console.error(
    `alpaca-trading MCP server ready — ${registry.length} tools` +
    `${READ_ONLY ? " (read-only: order tools withheld)" : ""}. ${mode}`
  )
}

main().catch((error) => {
  console.error("alpaca-trading MCP server failed to start:", error)
  process.exit(1)
})
