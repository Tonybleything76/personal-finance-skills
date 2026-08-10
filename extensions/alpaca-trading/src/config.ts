import type { AlpacaConfig, AlpacaEnv } from "./types.js"
import { resolveSecret } from "finance-core/credentials"

const BASE_URLS: Record<AlpacaEnv, string> = {
  paper: "https://paper-api.alpaca.markets",
  live: "https://api.alpaca.markets",
}

const DATA_BASE_URL = "https://data.alpaca.markets"

export class LiveTradingConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "LiveTradingConfigError"
  }
}

/**
 * Resolve the trading environment.
 *
 * Defaults to paper. This is the only extension in the project that can spend
 * money, and the difference between the two environments is one word in an env
 * var, so the default is the harmless one and reaching the other has to be
 * deliberate. An unrecognised value is an error rather than a silent fallback:
 * a typo like "Live" or "production" must not quietly land somewhere else.
 */
export function resolveEnv(raw: string | undefined): AlpacaEnv {
  if (raw === undefined || raw === "") return "paper"
  if (raw === "paper" || raw === "live") return raw
  throw new LiveTradingConfigError(
    `ALPACA_ENV must be "paper" or "live", got "${raw}". Refusing to guess which ` +
    `you meant when one of them trades real money.`
  )
}

/**
 * Accepts a number as well as a string: caps arrive as strings from the
 * environment but as numbers from programmatic callers, and silently accepting
 * only one shape would make the other fail in a confusing way.
 */
function parsePositiveNumber(
  raw: string | number | undefined,
  name: string
): number | undefined {
  if (raw === undefined || raw === "") return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new LiveTradingConfigError(`${name} must be a positive number, got "${raw}"`)
  }
  return value
}

export interface BuildConfigOptions {
  readonly apiKeyEnv?: string
  readonly apiSecretEnv?: string
  readonly env?: string
  readonly maxOrderQty?: string | number
  readonly maxOrderNotional?: string | number
}

/**
 * Build the Alpaca configuration.
 *
 * Credentials resolve from the Keychain first and the environment second, and
 * both are required — unlike the market data extensions, no Alpaca tool works
 * without them, so absence is an error rather than a null.
 *
 * Live trading additionally requires at least one order cap. An agent placing
 * orders against a real brokerage account with no stated ceiling is a
 * configuration nobody chooses on purpose; if you mean to trade real money,
 * say how much.
 */
export function buildConfig(options: BuildConfigOptions = {}): AlpacaConfig {
  const env = resolveEnv(options.env)
  const maxOrderQty = parsePositiveNumber(options.maxOrderQty, "ALPACA_MAX_ORDER_QTY")
  const maxOrderNotional = parsePositiveNumber(
    options.maxOrderNotional,
    "ALPACA_MAX_ORDER_NOTIONAL"
  )

  if (env === "live" && maxOrderQty === undefined && maxOrderNotional === undefined) {
    throw new LiveTradingConfigError(
      "ALPACA_ENV=live requires an order ceiling. Set ALPACA_MAX_ORDER_NOTIONAL " +
      "(dollars per order) or ALPACA_MAX_ORDER_QTY (shares per order), or switch " +
      "back to paper. Refusing to trade real money with no stated limit."
    )
  }

  return {
    apiKey: resolveSecret(options.apiKeyEnv ?? "ALPACA_API_KEY"),
    apiSecret: resolveSecret(options.apiSecretEnv ?? "ALPACA_API_SECRET"),
    env,
    baseUrl: BASE_URLS[env],
    dataBaseUrl: DATA_BASE_URL,
    maxOrderQty,
    maxOrderNotional,
  }
}

/** One-line description of the active configuration, for the startup banner. */
export function describeConfig(config: AlpacaConfig): string {
  const caps: string[] = []
  if (config.maxOrderNotional !== undefined) caps.push(`max $${config.maxOrderNotional}/order`)
  if (config.maxOrderQty !== undefined) caps.push(`max ${config.maxOrderQty} shares/order`)
  const capText = caps.length > 0 ? caps.join(", ") : "no order ceiling"
  return config.env === "live"
    ? `LIVE — real money, ${capText}`
    : `paper — simulated money, ${capText}`
}
