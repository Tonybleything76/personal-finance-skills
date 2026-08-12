import type { PlaidApi } from 'plaid'
import {
  GetAccountsInput,
  type GetAccountsOutput,
  type PlaidAccount,
  formatPlaidError,
} from '../types.js'

export async function getAccounts(
  client: PlaidApi,
  rawInput: unknown
): Promise<GetAccountsOutput> {
  const input = GetAccountsInput.parse(rawInput)

  try {
    // /accounts/balance/get forces a fetch from the institution; /accounts/get
    // returns Plaid's cached copy, refreshed on Plaid's own schedule. This tool
    // promises "current balances", and the cached figure is not one: measured
    // against a live checking account at a major US bank, the two differed by
    // more than $180 on the same day. A balance that is quietly hours old is the
    // kind of wrong that gets spent.
    const response = await client.accountsBalanceGet({
      access_token: input.accessToken,
      options: input.accountIds
        ? { account_ids: input.accountIds }
        : undefined,
    })

    const accounts: PlaidAccount[] = response.data.accounts.map(acct => ({
      accountId: acct.account_id,
      name: acct.name,
      officialName: acct.official_name ?? null,
      type: acct.type,
      subtype: acct.subtype ?? null,
      mask: acct.mask ?? null,
      balances: {
        available: acct.balances.available ?? null,
        current: acct.balances.current ?? null,
        limit: acct.balances.limit ?? null,
        isoCurrencyCode: acct.balances.iso_currency_code ?? null,
      },
    }))

    return {
      accounts,
      itemId: response.data.item.item_id,
      requestId: response.data.request_id,
    }
  } catch (err) {
    throw formatPlaidError(err)
  }
}
