import { Configuration, PlaidApi, PlaidEnvironments } from 'plaid'
import { resolveSecret } from 'finance-core/credentials'

export interface PlaidConfig {
  readonly clientId: string
  readonly secret: string
  readonly env: 'sandbox' | 'development' | 'production'
  readonly webhookUrl?: string
  readonly clientName: string
  readonly countryCodes: readonly string[]
}

/**
 * Look up an API credential.
 *
 * Delegates to finance-core, which reads the macOS Keychain first and the
 * environment second, so a stray export cannot shadow the stored credential.
 * The name is unchanged — the same PLAID_CLIENT_ID / PLAID_SECRET labels are
 * now Keychain account names as well as env var names.
 */
function resolveEnvVar(credentialName: string, label: string): string {
  try {
    return resolveSecret(credentialName)
  } catch (err) {
    throw new Error(
      `Missing credential "${credentialName}" for ${label}. ` +
      `Store it with: scripts/set-credential.sh ${credentialName}`,
      { cause: err }
    )
  }
}

function resolveBasePath(env: PlaidConfig['env']): string {
  const paths: Record<PlaidConfig['env'], string> = {
    sandbox: PlaidEnvironments.sandbox,
    development: PlaidEnvironments.development,
    production: PlaidEnvironments.production,
  }
  return paths[env]
}

/**
 * The credential name holding the secret for a given environment.
 *
 * Plaid issues a distinct secret per environment against a single client_id, so
 * one `PLAID_SECRET` cannot serve both. Naming them per environment lets the
 * sandbox and production secrets sit in the Keychain at the same time — moving
 * to production then costs nothing, where a single shared name would mean
 * overwriting the sandbox secret and losing the only safe place to test.
 *
 * There is deliberately no fallback to a bare `PLAID_SECRET`. Falling back would
 * send a sandbox secret to the production host and surface as an opaque Plaid
 * auth error on the first call; failing here instead names the exact credential
 * to store.
 */
export function secretNameForEnv(env: PlaidConfig['env']): string {
  return `PLAID_SECRET_${env.toUpperCase()}`
}

export function buildPlaidConfig(pluginConfig: Record<string, unknown>): PlaidConfig {
  const env = (pluginConfig.plaidEnv as PlaidConfig['env']) ?? 'sandbox'
  const clientIdEnv = (pluginConfig.plaidClientIdEnv as string) ?? 'PLAID_CLIENT_ID'
  const secretEnv = (pluginConfig.plaidSecretEnv as string) ?? secretNameForEnv(env)

  return {
    clientId: resolveEnvVar(clientIdEnv, 'Plaid Client ID'),
    secret: resolveEnvVar(secretEnv, `Plaid Secret (${env})`),
    env,
    webhookUrl: pluginConfig.webhookUrl as string | undefined,
    clientName: (pluginConfig.clientName as string) ?? 'OpenClaw Finance',
    countryCodes: (pluginConfig.countryCodes as string[]) ?? ['US'],
  }
}

/**
 * Axios defaults to waiting forever. `/accounts/balance/get` fetches from the
 * institution rather than Plaid's cache, so an unresponsive bank leaves the
 * caller hanging with no error and nothing to cancel. Plaid suggests allowing
 * around a minute for Balance; past that, a timeout the caller can report beats
 * a promise that never settles.
 */
const REQUEST_TIMEOUT_MS = 60_000

export function createPlaidClient(config: PlaidConfig): PlaidApi {
  const configuration = new Configuration({
    basePath: resolveBasePath(config.env),
    baseOptions: {
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        'PLAID-CLIENT-ID': config.clientId,
        'PLAID-SECRET': config.secret,
      },
    },
  })

  return new PlaidApi(configuration)
}
