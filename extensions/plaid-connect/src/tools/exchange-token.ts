import type { PlaidApi } from 'plaid'
import { createHash } from 'node:crypto'
import {
  ExchangeTokenInput,
  type ExchangeTokenOutput,
  formatPlaidError,
  isPlaidApiError,
} from '../types.js'

/**
 * Exchange a Plaid Link public token for a permanent access token.
 *
 * The access token is deliberately absent from the return value — the caller
 * gets a hash reference, so the raw token cannot leak through a logged or
 * model-visible result. To persist it, pass `onAccessToken`: it is invoked with
 * the real token inside this function, letting the caller put it somewhere safe
 * (the Keychain) without the token ever crossing the return boundary.
 *
 * The parameter is optional so existing callers are unaffected. Without it the
 * token is simply discarded, which is what this function did before — usable
 * only to confirm the exchange succeeded.
 */
export async function exchangeToken(
  client: PlaidApi,
  rawInput: unknown,
  onAccessToken?: (accessToken: string) => void
): Promise<ExchangeTokenOutput> {
  const input = ExchangeTokenInput.parse(rawInput)

  try {
    const response = await client.itemPublicTokenExchange({
      public_token: input.publicToken,
    })

    const accessToken = response.data.access_token
    const tokenRef = createHash('sha256')
      .update(accessToken)
      .digest('hex')
      .slice(0, 16)

    // Persist before returning: if storage fails, the caller learns about it
    // here rather than discovering later that the connection is unusable.
    onAccessToken?.(accessToken)

    return {
      itemId: response.data.item_id,
      accessTokenRef: `plaid_at_${tokenRef}`,
      requestId: response.data.request_id,
    }
  } catch (err) {
    // `onAccessToken` runs inside this try, so a Keychain failure lands here.
    // Reshaping it as a Plaid error would misattribute a local fault to the API.
    if (!isPlaidApiError(err)) throw err
    throw formatPlaidError(err)
  }
}
