#!/usr/bin/env node
/**
 * MCP server entry point for plaid-connect.
 *
 * Replaces the OpenClaw plugin registration in `index.ts`. The tool modules and
 * their Zod validation are imported unchanged; only host registration and
 * credential handling differ.
 *
 * The significant change from the OpenClaw version is that Plaid access tokens
 * no longer appear in tool signatures. Previously every read tool took
 * `accessToken` as an input, which meant the model had to hold a long-lived
 * bank credential in its context to make a call. Here the model passes a
 * `handle` — an opaque label like "chase-checking" — and this layer resolves it
 * to the real token from the Keychain immediately before invoking the tool. The
 * token exists only inside this process.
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
import type { PlaidApi } from "plaid"

import { buildPlaidConfig, createPlaidClient, type PlaidConfig } from "./config.js"
import { isPlaidToolError } from "./types.js"
import { storeToken, resolveToken, listHandles, forgetToken } from "./token-store.js"

import { createLinkToken } from "./tools/create-link-token.js"
import { exchangeToken } from "./tools/exchange-token.js"
import { completeLink } from "./tools/complete-link.js"
import { getAccounts } from "./tools/get-accounts.js"
import { getTransactions } from "./tools/get-transactions.js"
import { getInvestments } from "./tools/get-investments.js"
import { getLiabilities } from "./tools/get-liabilities.js"
import { getRecurring } from "./tools/get-recurring.js"
import { webhookHandler } from "./tools/webhook-handler.js"

// --- Client ---

/**
 * Built lazily so the server can start, list its tools, and report a missing
 * credential as a tool error rather than dying before the host ever connects.
 */
let clientCache: { client: PlaidApi; config: PlaidConfig } | null = null

function getClient(): { client: PlaidApi; config: PlaidConfig } {
  if (clientCache) return clientCache
  const config = buildPlaidConfig({
    plaidEnv: process.env.PLAID_ENV ?? "sandbox",
    clientName: process.env.PLAID_CLIENT_NAME ?? "Personal Finance",
  })
  clientCache = { client: createPlaidClient(config), config }
  return clientCache
}

// --- Shared schema fragments ---

const HANDLE_PROPERTY = {
  type: "string",
  description:
    'Handle naming the linked account, e.g. "chase-checking". Use plaid_list_connections ' +
    "to see the available handles. The access token itself is never passed here — it is " +
    "resolved from the Keychain by the server.",
} as const

const ACCOUNT_IDS_PROPERTY = {
  type: "array",
  items: { type: "string" },
  description: "Filter to specific account IDs (optional)",
} as const

interface ToolEntry {
  readonly name: string
  readonly description: string
  readonly input_schema: Record<string, unknown>
  readonly handler: (input: Record<string, unknown>) => Promise<unknown>
}

/**
 * Wrap a tool that needs an access token.
 *
 * Swaps the model-supplied `handle` for the real token and hands the tool the
 * shape it already expects. The tool modules are unchanged, so their existing
 * tests still describe real behaviour.
 */
function withToken(
  fn: (client: PlaidApi, input: unknown) => Promise<unknown>
): (input: Record<string, unknown>) => Promise<unknown> {
  return async (input) => {
    const { handle, ...rest } = input as { handle?: unknown }
    if (typeof handle !== "string") {
      throw new Error('Missing required "handle" — the name of the linked account to query.')
    }
    const { client } = getClient()
    return fn(client, { ...rest, accessToken: resolveToken(handle) })
  }
}

// --- Tool Registry ---

const registry: readonly ToolEntry[] = [
  {
    name: "plaid_create_link_token",
    description:
      "Initialize Plaid Link for account connection. Set hostedLink true to get a hostedLinkUrl the " +
      "user opens in a browser — required in practice for OAuth banks unless you host your own HTTPS " +
      "redirect endpoint. Finish the flow with plaid_complete_link.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        products: {
          type: "array",
          items: { type: "string" },
          description:
            "Products to initialize now, e.g. transactions or investments. These cannot be removed " +
            "from the Item later, and Link hides any institution that does not support all of them.",
        },
        additionalConsentedProducts: {
          type: "array",
          items: { type: "string" },
          description:
            "Products consented to now but activated later. These do not filter institutions and " +
            "can be enabled without sending the user through Link again.",
        },
        redirectUri: { type: "string", description: "OAuth redirect URI (optional)" },
        hostedLink: {
          type: "boolean",
          description: "Ask Plaid to host the Link UI and return hostedLinkUrl.",
        },
      },
      required: ["userId", "products"],
    },
    handler: async (input) => {
      const { client, config } = getClient()
      return createLinkToken(client, config, input)
    },
  },

  {
    name: "plaid_complete_link",
    description:
      "Finish a hosted Link session after the user has completed it in their browser, and store the " +
      "connection under a handle. Returns the item ID and a hash reference — never a token. Run this " +
      "after plaid_create_link_token with hostedLink true.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        linkToken: {
          type: "string",
          description: "The link_token returned by plaid_create_link_token.",
        },
        handle: {
          type: "string",
          pattern: "^[a-z0-9][a-z0-9-]{0,63}$",
          description:
            'Name to store this connection under, e.g. "chase-checking". Lowercase letters, digits ' +
            "and hyphens. Reusing an existing handle replaces that connection.",
        },
      },
      required: ["userId", "linkToken", "handle"],
    },
    handler: async (input) => {
      const { handle } = input as { handle?: unknown }
      if (typeof handle !== "string") {
        throw new Error('Missing required "handle" — the name to store this connection under.')
      }
      const { client } = getClient()
      const result = await completeLink(client, input, (accessToken) => {
        storeToken(handle, accessToken)
      })
      return { ...result, storedIn: "keychain" }
    },
  },

  {
    name: "plaid_exchange_token",
    description:
      "Exchange a Plaid Link public_token for a permanent access token and store it under a handle. " +
      "Returns the item ID and a hash reference — never the token itself. Use the handle for all " +
      "subsequent calls.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        publicToken: {
          type: "string",
          description: "Public token from Plaid Link onSuccess callback",
        },
        handle: {
          type: "string",
          pattern: "^[a-z0-9][a-z0-9-]{0,63}$",
          description:
            'Name to store this connection under, e.g. "chase-checking". Lowercase letters, ' +
            "digits and hyphens. Reusing an existing handle replaces that connection.",
        },
        institution: {
          type: "object",
          properties: {
            institutionId: { type: "string" },
            name: { type: "string" },
          },
          description: "Institution metadata from Link",
        },
        accounts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              type: { type: "string" },
              subtype: { type: "string" },
              mask: { type: "string" },
            },
          },
          description: "Account metadata from Link",
        },
      },
      required: ["userId", "publicToken", "handle"],
    },
    handler: async (input) => {
      const { handle, ...rest } = input as { handle?: unknown }
      if (typeof handle !== "string") {
        throw new Error('Missing required "handle" — the name to store this connection under.')
      }
      const { client } = getClient()
      // The token is captured by the callback and written straight to the
      // Keychain; it is never part of the value returned to the model.
      const result = await exchangeToken(client, rest, (accessToken) => {
        storeToken(handle, accessToken)
      })
      return { ...result, handle, storedIn: "keychain" }
    },
  },

  {
    name: "plaid_list_connections",
    description:
      "List the handles of linked Plaid accounts. Returns labels only, never tokens. " +
      "Call this to discover which handles the other tools accept.",
    input_schema: { type: "object", additionalProperties: false, properties: {} },
    handler: async () => {
      const handles = listHandles()
      return {
        handles,
        count: handles.length,
        ...(handles.length === 0
          ? { hint: "No accounts linked yet. Use plaid_create_link_token then plaid_exchange_token." }
          : {}),
      }
    },
  },

  {
    name: "plaid_forget_connection",
    description:
      "Remove a stored Plaid connection and delete its access token from the Keychain. " +
      "The bank link itself is not revoked at Plaid — do that in the institution's portal.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: { handle: HANDLE_PROPERTY },
      required: ["handle"],
    },
    handler: async (input) => {
      const handle = input.handle as string
      const removed = forgetToken(handle)
      return { handle, removed, remaining: listHandles() }
    },
  },

  {
    name: "plaid_get_accounts",
    description:
      "List connected accounts with balances fetched live from the bank. Returns account IDs, " +
      "types, names, balance details, and `balanceSource` — 'live', or 'cached' when the bank " +
      "could not be reached and Plaid's stored copy was used instead, which may be hours old. " +
      "This is a real-time fetch: it is billed per call under Plaid's Balance product and is " +
      "rate-limited per Item, so call it once and reuse the result rather than polling.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        handle: HANDLE_PROPERTY,
        accountIds: ACCOUNT_IDS_PROPERTY,
        minLastUpdatedDatetime: {
          type: "string",
          description:
            "Oldest acceptable balance, ISO 8601 (e.g. 2026-08-11T00:00:00Z). Only needed at " +
            "Capital One when the request covers a credit card or other non-depository " +
            "account; supplied automatically on retry if the bank demands it.",
        },
      },
      required: ["userId", "handle"],
    },
    handler: withToken(getAccounts),
  },

  {
    name: "plaid_get_transactions",
    description:
      "Fetch transactions using cursor-based sync. Returns added, modified, and removed " +
      "transactions since the last cursor, with amounts, dates and spending categories. " +
      "Check `merchantsRedacted` in the result: when true, this host strips counterparty " +
      "names, so `name` and `merchantName` are null by policy — the data is present, the " +
      "identities are withheld. Say so rather than reporting the transactions as missing, " +
      "and answer from amounts, dates and categories instead.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        handle: HANDLE_PROPERTY,
        cursor: {
          type: "string",
          description: "Sync cursor from previous call (omit for initial sync)",
        },
        count: { type: "number", description: "Max transactions per page (1-500)" },
      },
      required: ["userId", "handle"],
    },
    handler: withToken(getTransactions),
  },

  {
    name: "plaid_get_investments",
    description:
      "Fetch investment holdings, securities metadata, and recent investment transactions for an account.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        handle: HANDLE_PROPERTY,
        startDate: {
          type: "string",
          description: "Start date for investment transactions (YYYY-MM-DD)",
        },
        endDate: {
          type: "string",
          description: "End date for investment transactions (YYYY-MM-DD)",
        },
      },
      required: ["userId", "handle"],
    },
    handler: withToken(getInvestments),
  },

  {
    name: "plaid_get_liabilities",
    description:
      "Fetch liability data including credit cards, student loans, and mortgages with payment details, " +
      "interest rates, and due dates.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        handle: HANDLE_PROPERTY,
        accountIds: ACCOUNT_IDS_PROPERTY,
      },
      required: ["userId", "handle"],
    },
    handler: withToken(getLiabilities),
  },

  {
    name: "plaid_get_recurring",
    description:
      "Identify recurring transactions (subscriptions, income, bills). Returns inflow and outflow " +
      "streams with frequency and amount details.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string", description: "Unique user identifier" },
        handle: HANDLE_PROPERTY,
        accountIds: ACCOUNT_IDS_PROPERTY,
      },
      required: ["userId", "handle"],
    },
    handler: withToken(getRecurring),
  },

  {
    name: "plaid_webhook_handler",
    description:
      "Process incoming Plaid webhooks. Validates webhook type and returns structured event data " +
      "for downstream processing.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        headers: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "HTTP headers from the webhook request",
        },
        body: { type: "object", description: "Webhook payload body" },
      },
      required: ["headers", "body"],
    },
    handler: async (input) => webhookHandler(input),
  },
]

const byName = new Map(registry.map((entry) => [entry.name, entry]))

// --- Server ---

const server = new Server(
  { name: "plaid-connect", version: "0.1.0" },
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
  const entry = byName.get(request.params.name)
  if (!entry) {
    return {
      content: [{ type: "text" as const, text: `Unknown tool: ${request.params.name}` }],
      isError: true,
    }
  }

  try {
    const result = await entry.handler((request.params.arguments ?? {}) as Record<string, unknown>)
    return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] }
  } catch (error) {
    // Returned as content rather than thrown, so the model can react to the
    // failure instead of the call dying at the transport layer.
    //
    // formatPlaidError returns a plain object, not an Error, so `String(error)`
    // would render every Plaid API failure as "[object Object]" and discard the
    // error code that says what actually went wrong.
    const message = isPlaidToolError(error)
      ? `${error.errorType}/${error.errorCode}: ${error.errorMessage}` +
        (error.requestId ? ` (request ${error.requestId})` : "")
      : error instanceof Error
        ? error.message
        : JSON.stringify(error)
    return {
      content: [{ type: "text" as const, text: `Tool ${request.params.name} failed: ${message}` }],
      isError: true,
    }
  }
})

async function main(): Promise<void> {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // The banner must not decide whether the server runs. A Keychain locked at
  // launch (a launchd start before login, say) may well be unlocked by the time
  // a tool is actually called, so report it and come up anyway — the tools
  // themselves still refuse to guess.
  let connections: string
  try {
    connections = `${listHandles().length} linked connection(s)`
  } catch (error) {
    connections = `linked connections unknown (${(error as Error).message})`
  }
  // stdout is the MCP channel — logging there corrupts the protocol.
  console.error(`plaid-connect MCP server ready — ${registry.length} tools, ${connections}`)
}

main().catch((error) => {
  console.error("plaid-connect MCP server failed to start:", error)
  process.exit(1)
})
