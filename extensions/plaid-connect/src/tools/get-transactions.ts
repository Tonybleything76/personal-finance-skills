import type { PlaidApi } from 'plaid'
import {
  GetTransactionsInput,
  type GetTransactionsOutput,
  type PlaidTransaction,
  formatPlaidError,
} from '../types.js'

/**
 * Should counterparty identities be stripped from the result?
 *
 * A transaction feed names who you paid. Over a few months that is a list of
 * your landlord, the people you send money to, and — the reason this exists —
 * your doctors, by name. Amounts, dates and categories answer "how much did I
 * spend on groceries" without any of that.
 *
 * This is read from the environment, deliberately, and is NOT a tool parameter.
 * The caller here is usually a language model, and a model that can pass
 * `includeNames: true` can undo the protection the moment it decides the names
 * would help it answer. A control the caller can switch off is not a control.
 * The host decides: an unattended host that relays over a chat service sets
 * this; a local host with a human reading the screen does not.
 *
 * Read per call rather than cached at import so a host can change it without
 * restarting the server.
 */
function redactMerchants(): boolean {
  const raw = process.env.PLAID_REDACT_MERCHANTS
  if (raw === undefined) return false
  const value = raw.trim().toLowerCase()
  // Anything other than an explicit off means on: a typo in this setting should
  // fail toward privacy, not away from it.
  return value !== '' && value !== 'false' && value !== '0' && value !== 'no'
}

function mapTransaction(txn: any, redact: boolean): PlaidTransaction {
  return {
    transactionId: txn.transaction_id,
    accountId: txn.account_id,
    amount: txn.amount,
    isoCurrencyCode: txn.iso_currency_code ?? null,
    date: txn.date,
    // `name` is the raw statement line and `merchantName` the cleaned version;
    // both identify the counterparty, so both go or neither does.
    name: redact ? null : txn.name,
    merchantName: redact ? null : (txn.merchant_name ?? null),
    paymentChannel: txn.payment_channel,
    pending: txn.pending,
    category: txn.category ?? null,
    personalFinanceCategory: txn.personal_finance_category
      ? {
          primary: txn.personal_finance_category.primary,
          detailed: txn.personal_finance_category.detailed,
        }
      : null,
  }
}

export async function getTransactions(
  client: PlaidApi,
  rawInput: unknown
): Promise<GetTransactionsOutput> {
  const input = GetTransactionsInput.parse(rawInput)
  const redact = redactMerchants()

  try {
    const response = await client.transactionsSync({
      access_token: input.accessToken,
      cursor: input.cursor ?? '',
      count: input.count,
    })

    return {
      added: response.data.added.map(t => mapTransaction(t, redact)),
      modified: response.data.modified.map(t => mapTransaction(t, redact)),
      removed: response.data.removed.map(r => r.transaction_id),
      nextCursor: response.data.next_cursor,
      hasMore: response.data.has_more,
      requestId: response.data.request_id,
      // Stated in the payload so a caller can say "I can see amounts and
      // categories but not merchants" rather than reporting a feed of nulls as
      // if the bank returned nothing.
      merchantsRedacted: redact,
    }
  } catch (err) {
    throw formatPlaidError(err)
  }
}
