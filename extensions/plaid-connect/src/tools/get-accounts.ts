import type { AccountBase, AccountsGetResponse, PlaidApi } from 'plaid'
import {
  GetAccountsInput,
  type GetAccountsOutput,
  type PlaidAccount,
  formatPlaidError,
} from '../types.js'

/**
 * Plaid error codes where the institution, not the request, is at fault.
 *
 * On these the live fetch is abandoned for Plaid's cached copy, clearly labelled
 * as cached. A balance a few hours old still answers "roughly what have I got";
 * an error answers nothing, and this tool feeds snapshots that would otherwise
 * fail wholesale because a bank was down for twenty minutes.
 *
 * ITEM_LOGIN_REQUIRED is deliberately absent. It means the link is broken and
 * needs the user's attention, so serving a cached balance would hide a fault
 * that only gets worse while hidden.
 */
const TRANSIENT_CODES = new Set([
  'INSTITUTION_DOWN',
  'INSTITUTION_NOT_RESPONDING',
  'INSTITUTION_NOT_AVAILABLE',
  'INSTITUTION_NO_LONGER_SUPPORTED',
  'PLANNED_MAINTENANCE',
  'RATE_LIMIT_EXCEEDED',
  'ACCOUNTS_BALANCE_GET_LIMIT',
  'INTERNAL_SERVER_ERROR',
])

function plaidErrorCode(err: unknown): string | null {
  const data = (err as { response?: { data?: { error_code?: string } } })?.response?.data
  return typeof data?.error_code === 'string' ? data.error_code : null
}

function plaidErrorMessage(err: unknown): string {
  const data = (err as { response?: { data?: { error_message?: string } } })?.response?.data
  return typeof data?.error_message === 'string' ? data.error_message : ''
}

/**
 * Does this failure mean Capital One wants an explicit staleness ceiling?
 *
 * Matched on the field name rather than the code alone: INVALID_FIELD covers
 * every malformed field, and retrying an unrelated one with a timestamp would
 * just fail again more confusingly.
 */
function wantsMinLastUpdated(err: unknown): boolean {
  return (
    plaidErrorCode(err) === 'INVALID_FIELD' &&
    /min_last_updated_datetime/.test(plaidErrorMessage(err))
  )
}

function mapAccount(acct: AccountBase): PlaidAccount {
  return {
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
  }
}

function toOutput(
  data: AccountsGetResponse,
  balanceSource: 'live' | 'cached',
  cachedBecause?: string
): GetAccountsOutput {
  return {
    accounts: data.accounts.map(mapAccount),
    itemId: data.item.item_id,
    requestId: data.request_id,
    balanceSource,
    ...(cachedBecause ? { cachedBecause } : {}),
  }
}

export async function getAccounts(
  client: PlaidApi,
  rawInput: unknown
): Promise<GetAccountsOutput> {
  const input = GetAccountsInput.parse(rawInput)

  const buildOptions = (minLastUpdatedDatetime?: string) => {
    const options: Record<string, unknown> = {}
    if (input.accountIds) options.account_ids = input.accountIds
    if (minLastUpdatedDatetime) options.min_last_updated_datetime = minLastUpdatedDatetime
    return Object.keys(options).length > 0 ? options : undefined
  }

  try {
    // /accounts/balance/get forces a fetch from the institution; /accounts/get
    // returns Plaid's cached copy, refreshed on Plaid's own schedule. This tool
    // promises "current balances", and the cached figure is not one: measured
    // against a live checking account at a major US bank, the two differed by
    // more than $180 on the same day. A balance that is quietly hours old is the
    // kind of wrong that gets spent.
    const response = await client.accountsBalanceGet({
      access_token: input.accessToken,
      options: buildOptions(input.minLastUpdatedDatetime) as never,
    })
    return toOutput(response.data, 'live')
  } catch (err) {
    // Capital One rejects a request touching a non-depository account unless it
    // is told how stale a balance it may serve. Retry once with a day's ceiling
    // rather than failing every account on the Item over one credit card.
    if (wantsMinLastUpdated(err) && !input.minLastUpdatedDatetime) {
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000)
        .toISOString()
        .replace(/\.\d{3}Z$/, 'Z')
      const retried = await client
        .accountsBalanceGet({
          access_token: input.accessToken,
          options: buildOptions(oneDayAgo) as never,
        })
        .catch((retryErr: unknown) => {
          throw formatPlaidError(retryErr)
        })
      return toOutput(retried.data, 'live')
    }

    const code = plaidErrorCode(err)
    if (code && TRANSIENT_CODES.has(code)) {
      try {
        const cached = await client.accountsGet({
          access_token: input.accessToken,
          options: input.accountIds ? { account_ids: input.accountIds } : undefined,
        })
        return toOutput(cached.data, 'cached', code)
      } catch {
        // The cached read failed too. Report the original fault, which describes
        // the real problem, rather than the consequence of working around it.
        throw formatPlaidError(err)
      }
    }

    throw formatPlaidError(err)
  }
}
