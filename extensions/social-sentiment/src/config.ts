import type { SocialSentimentConfig } from "./types.js"
import { resolveSecretOrNull } from "finance-core/credentials"

/**
 * Build the provider configuration.
 *
 * Credentials resolve from the macOS Keychain first and the environment second
 * — see finance-core/credentials. The names are unchanged, so
 * X_API_BEARER_TOKEN is now a Keychain account name as well as an env var
 * name.
 *
 * Both keys are optional and resolve to null when absent. StockTwits needs no
 * credential at all, so the extension is useful with nothing configured; the
 * clients reject a null key at call time with a message naming the credential.
 */
export function buildConfig(pluginConfig: {
  readonly xApiBearerTokenEnv?: string
  readonly quiverApiKeyEnv?: string
}): SocialSentimentConfig {
  const xEnvVar = pluginConfig.xApiBearerTokenEnv ?? "X_API_BEARER_TOKEN"
  const quiverEnvVar = pluginConfig.quiverApiKeyEnv ?? "QUIVER_API_KEY"

  return {
    stocktwitsBaseUrl: "https://api.stocktwits.com/api/2",
    xApiBearerToken: resolveSecretOrNull(xEnvVar),
    xApiBaseUrl: "https://api.twitter.com/2",
    quiverApiKey: resolveSecretOrNull(quiverEnvVar),
    quiverBaseUrl: "https://api.quiverquant.com/beta/live",
  }
}

/**
 * Report which providers are usable, for the startup line and diagnostics.
 *
 * StockTwits needs no credential and is therefore always available; it is not
 * listed here.
 */
export function configuredProviders(config: SocialSentimentConfig): {
  readonly configured: readonly string[]
  readonly missing: readonly string[]
} {
  const providers: ReadonlyArray<readonly [string, string | null]> = [
    ["X_API_BEARER_TOKEN", config.xApiBearerToken],
    ["QUIVER_API_KEY", config.quiverApiKey],
  ]

  return {
    configured: providers.filter(([, key]) => key !== null).map(([name]) => name),
    missing: providers.filter(([, key]) => key === null).map(([name]) => name),
  }
}
