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

export function buildPlaidConfig(pluginConfig: Record<string, unknown>): PlaidConfig {
  const clientIdEnv = (pluginConfig.plaidClientIdEnv as string) ?? 'PLAID_CLIENT_ID'
  const secretEnv = (pluginConfig.plaidSecretEnv as string) ?? 'PLAID_SECRET'

  return {
    clientId: resolveEnvVar(clientIdEnv, 'Plaid Client ID'),
    secret: resolveEnvVar(secretEnv, 'Plaid Secret'),
    env: (pluginConfig.plaidEnv as PlaidConfig['env']) ?? 'sandbox',
    webhookUrl: pluginConfig.webhookUrl as string | undefined,
    clientName: (pluginConfig.clientName as string) ?? 'OpenClaw Finance',
    countryCodes: (pluginConfig.countryCodes as string[]) ?? ['US'],
  }
}

export function createPlaidClient(config: PlaidConfig): PlaidApi {
  const configuration = new Configuration({
    basePath: resolveBasePath(config.env),
    baseOptions: {
      headers: {
        'PLAID-CLIENT-ID': config.clientId,
        'PLAID-SECRET': config.secret,
      },
    },
  })

  return new PlaidApi(configuration)
}
