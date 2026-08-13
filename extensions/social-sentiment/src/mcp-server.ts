#!/usr/bin/env node
/**
 * MCP server entry point for social-sentiment.
 *
 * Replaces the OpenClaw plugin registration in `index.ts`. The six tool modules
 * are imported unchanged — each already exposes { name, description,
 * input_schema, handler } — so this file is registration and transport only.
 *
 * Everything here reads public social data. The credentials are rate-limit
 * identifiers rather than account credentials, but they still resolve from the
 * Keychain, because one credential path across the project is easier to reason
 * about than two.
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
import type { SocialSentimentConfig } from "./types.js"

import { stocktwitsSentimentTool } from "./tools/stocktwits-sentiment.js"
import { stocktwitsTrendingTool } from "./tools/stocktwits-trending.js"
import { xSearchTool } from "./tools/x-search.js"
import { xUserTimelineTool } from "./tools/x-user-timeline.js"
import { xCashtagTool } from "./tools/x-cashtag.js"
import { quiverCongressTool } from "./tools/quiver-congress.js"

interface ToolDef {
  readonly name: string
  readonly description: string
  readonly input_schema: Record<string, unknown>
  readonly handler: (
    input: any,
    context: { config: SocialSentimentConfig }
  ) => Promise<unknown>
}

const registry: ReadonlyArray<ToolDef> = [
  stocktwitsSentimentTool,
  stocktwitsTrendingTool,
  xSearchTool,
  xUserTimelineTool,
  xCashtagTool,
  quiverCongressTool,
]

const byName = new Map(registry.map((tool) => [tool.name, tool]))

/**
 * Built lazily and cached — lazy so a missing key cannot kill the process
 * before the host completes its handshake, cached because resolution shells
 * out to `security` once per credential.
 */
let configCache: SocialSentimentConfig | null = null

function getConfig(): SocialSentimentConfig {
  if (configCache) return configCache
  configCache = buildConfig({})
  return configCache
}

const server = new Server(
  { name: "social-sentiment", version: "0.1.0" },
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
    // The handlers return { success, data } | { success, error } and swallow
    // their own failures, so a false `success` is a normal result here.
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

  const { configured, missing } = configuredProviders(getConfig())
  // stdout is the MCP channel — logging there corrupts the protocol.
  console.error(
    `social-sentiment MCP server ready — ${registry.length} tools. ` +
    `Configured: ${configured.length > 0 ? configured.join(", ") : "none"}. ` +
    `Missing: ${missing.length > 0 ? missing.join(", ") : "none"}. ` +
    `StockTwits needs no key.`
  )
}

main().catch((error) => {
  console.error("social-sentiment MCP server failed to start:", error)
  process.exit(1)
})
