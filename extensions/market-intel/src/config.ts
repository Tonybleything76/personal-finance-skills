import type { MarketIntelConfig } from "./types.js"
import { resolveSecretOrNull } from "finance-core/credentials"

interface PluginConfigInput {
  readonly finnhubApiKeyEnv?: string
  readonly fredApiKeyEnv?: string
  readonly blsApiKeyEnv?: string
  readonly alphaVantageApiKeyEnv?: string
  readonly secEdgarUserAgent?: string
}

/**
 * Build the provider configuration.
 *
 * API keys resolve from the macOS Keychain first and the environment second —
 * see finance-core/credentials for why the Keychain wins. The names are
 * unchanged, so FINNHUB_API_KEY is now a Keychain account name as well as an
 * env var name.
 *
 * Every key is optional and resolves to null when absent. Each provider backs
 * a different subset of the ten tools, so a missing FRED key should cost you
 * the two FRED tools and nothing else. The clients reject a null key at call
 * time with a message naming the credential.
 */
export function buildConfig(pluginConfig: PluginConfigInput): MarketIntelConfig {
  const finnhubEnv = pluginConfig.finnhubApiKeyEnv ?? "FINNHUB_API_KEY"
  const fredEnv = pluginConfig.fredApiKeyEnv ?? "FRED_API_KEY"
  const blsEnv = pluginConfig.blsApiKeyEnv ?? "BLS_API_KEY"
  const alphaVantageEnv = pluginConfig.alphaVantageApiKeyEnv ?? "ALPHA_VANTAGE_API_KEY"

  return {
    finnhubApiKey: resolveSecretOrNull(finnhubEnv),
    finnhubBaseUrl: "https://finnhub.io/api/v1",
    fredApiKey: resolveSecretOrNull(fredEnv),
    fredBaseUrl: "https://api.stlouisfed.org/fred",
    blsApiKey: resolveSecretOrNull(blsEnv),
    blsBaseUrl: "https://api.bls.gov/publicAPI/v2",
    alphaVantageApiKey: resolveSecretOrNull(alphaVantageEnv),
    alphaVantageBaseUrl: "https://www.alphavantage.co/query",
    secEdgarBaseUrl: "https://efts.sec.gov/LATEST",
    // SEC requires a User-Agent identifying the requester with a real contact
    // address, and throttles or blocks requests that do not carry one. This
    // default is a placeholder; SEC_EDGAR_USER_AGENT should be set to a real
    // address before making sustained use of the EDGAR tools.
    secEdgarUserAgent:
      pluginConfig.secEdgarUserAgent ??
      process.env.SEC_EDGAR_USER_AGENT ??
      "PersonalFinanceSkill/1.0 (contact@example.com)",
  }
}

/**
 * Report which providers are usable, for diagnostics and for the startup line.
 *
 * SEC EDGAR needs no key — it is always available — so it is not listed here.
 */
export function configuredProviders(config: MarketIntelConfig): {
  readonly configured: readonly string[]
  readonly missing: readonly string[]
} {
  const providers: ReadonlyArray<readonly [string, string | null]> = [
    ["FINNHUB_API_KEY", config.finnhubApiKey],
    ["FRED_API_KEY", config.fredApiKey],
    ["BLS_API_KEY", config.blsApiKey],
    ["ALPHA_VANTAGE_API_KEY", config.alphaVantageApiKey],
  ]

  return {
    configured: providers.filter(([, key]) => key !== null).map(([name]) => name),
    missing: providers.filter(([, key]) => key === null).map(([name]) => name),
  }
}
