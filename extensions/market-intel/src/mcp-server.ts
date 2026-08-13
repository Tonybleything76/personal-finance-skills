#!/usr/bin/env node
/**
 * MCP server entry point for market-intel.
 *
 * Replaces the OpenClaw plugin registration in `index.ts`. The ten tool modules
 * are imported unchanged — each already exposes { name, description,
 * input_schema, handler } — so this file is registration and transport only.
 *
 * Unlike plaid-connect, nothing here handles a user's own money or credentials
 * in tool inputs: every tool reads public market and economic data. The API
 * keys are rate-limit identifiers rather than account credentials, but they
 * still resolve from the Keychain rather than the shell environment, because
 * one credential path across the whole project is easier to reason about than
 * two.
 *
 * Transport is stdio: the host spawns this file and talks over pipes. Nothing
 * is exposed to the network.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"

import { buildConfig, configuredProviders } from "./config.js"
import type { MarketIntelConfig } from "./types.js"

import { companyNewsTool } from "./tools/company-news.js"
import { marketNewsTool } from "./tools/market-news.js"
import { stockFundamentalsTool } from "./tools/stock-fundamentals.js"
import { analystRecommendationsTool } from "./tools/analyst-recommendations.js"
import { secFilingsTool } from "./tools/sec-filings.js"
import { secSearchTool } from "./tools/sec-search.js"
import { fredSeriesTool } from "./tools/fred-series.js"
import { fredSearchTool } from "./tools/fred-search.js"
import { blsDataTool } from "./tools/bls-data.js"
import { newsSentimentTool } from "./tools/news-sentiment.js"

interface ToolDef {
  readonly name: string
  readonly description: string
  readonly input_schema: Record<string, unknown>
  readonly handler: (
    input: any,
    context: { config: MarketIntelConfig }
  ) => Promise<unknown>
}

const registry: ReadonlyArray<ToolDef> = [
  companyNewsTool,
  marketNewsTool,
  stockFundamentalsTool,
  analystRecommendationsTool,
  secFilingsTool,
  secSearchTool,
  fredSeriesTool,
  fredSearchTool,
  blsDataTool,
  newsSentimentTool,
]

const byName = new Map(registry.map((tool) => [tool.name, tool]))

// --- Config ---

/**
 * Built lazily and cached.
 *
 * Lazy so a missing key cannot kill the process before the host completes its
 * handshake — a server that starts and explains itself beats one that refuses
 * to start. Cached because resolution shells out to `security` once per key,
 * and there is no reason to pay that on every call.
 */
let configCache: MarketIntelConfig | null = null

function getConfig(): MarketIntelConfig {
  if (configCache) return configCache
  configCache = buildConfig({
    secEdgarUserAgent: process.env.SEC_EDGAR_USER_AGENT,
  })
  return configCache
}

// --- Server ---

const server = new Server(
  { name: "market-intel", version: "0.1.0" },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: registry.map(({ name, description, input_schema }) => ({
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

  try {
    const result = await tool.handler(request.params.arguments ?? {}, {
      config: getConfig(),
    })
    // The tool handlers already return { success, data } | { success, error }
    // and swallow their own failures, so a false `success` is a normal result
    // here rather than a transport-level error.
    const isError =
      typeof result === "object" && result !== null && (result as { success?: boolean }).success === false
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
      ...(isError ? { isError: true } : {}),
    }
  } catch (error) {
    // Reached only if a handler throws past its own catch. Returned as content
    // rather than rethrown so the model can react instead of the call dying at
    // the transport layer.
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

  // Resolving here rather than at first call surfaces the provider situation
  // in the startup line, where it is visible while debugging. stdout is the
  // MCP channel — logging there corrupts the protocol.
  const { configured, missing } = configuredProviders(getConfig())
  console.error(
    `market-intel MCP server ready — ${registry.length} tools. ` +
    `Configured: ${configured.length > 0 ? configured.join(", ") : "none"}. ` +
    `Missing: ${missing.length > 0 ? missing.join(", ") : "none"}. ` +
    `SEC EDGAR needs no key.`
  )
}

main().catch((error) => {
  console.error("market-intel MCP server failed to start:", error)
  process.exit(1)
})
