import type { PlaidApi } from 'plaid'
import { createHash } from 'node:crypto'
import {
  CompleteLinkInput,
  type CompleteLinkOutput,
  formatPlaidError,
  isPlaidApiError,
} from '../types.js'

/**
 * Thrown when a Link session has not produced a public token yet.
 *
 * Distinct from a Plaid API error because the remedy is different: the user has
 * to go finish the flow in their browser, not fix a credential or a parameter.
 */
export class LinkNotCompleteError extends Error {
  constructor(detail: string) {
    super(
      `The Link session is not finished. ${detail} ` +
      `Open the hosted link URL, complete the bank login, then run this again. ` +
      `Plaid keeps session results for six hours after the session ends.`
    )
    this.name = 'LinkNotCompleteError'
  }
}

/**
 * Pull the public token out of a finished Link session.
 *
 * Two shapes carry it. `on_success` mirrors the browser onSuccess callback and
 * is the common case; `results.item_add_results` is the newer multi-Item shape.
 * Sessions are scanned newest-first so re-running after a retry picks up the
 * attempt that actually succeeded rather than an earlier abandoned one.
 */
interface SessionShape {
  readonly on_success?: {
    public_token: string
    metadata?: { institution?: { name?: string } | null } | null
  } | null
  readonly results?: {
    item_add_results?: Array<{ public_token: string; accounts?: unknown[] }>
  } | null
}

function extractPublicToken(
  sessions: ReadonlyArray<SessionShape>
): { publicToken: string; accountCount: number; institution?: string } | null {
  const newestFirst = [...sessions].reverse()

  for (const session of newestFirst) {
    // Only `on_success` carries the institution, so read it either way.
    const institution = session.on_success?.metadata?.institution?.name ?? undefined

    const fromResults = session.results?.item_add_results?.[0]
    if (fromResults?.public_token) {
      return {
        publicToken: fromResults.public_token,
        accountCount: fromResults.accounts?.length ?? 0,
        institution,
      }
    }
    if (session.on_success?.public_token) {
      return { publicToken: session.on_success.public_token, accountCount: 0, institution }
    }
  }
  return null
}

/**
 * Complete a Hosted Link session and store the resulting access token.
 *
 * The public token is fetched, exchanged and discarded inside this function.
 * Like `exchangeToken`, the real access token reaches the caller only through
 * `onAccessToken` — the return value carries a hash reference, so neither
 * credential can leak through a logged or model-visible result.
 */
export async function completeLink(
  client: PlaidApi,
  rawInput: unknown,
  onAccessToken: (accessToken: string) => void
): Promise<CompleteLinkOutput> {
  const input = CompleteLinkInput.parse(rawInput)

  try {
    const session = await client.linkTokenGet({ link_token: input.linkToken })
    const sessions = session.data.link_sessions ?? []

    if (sessions.length === 0) {
      throw new LinkNotCompleteError('No Link session has been started for this token.')
    }

    const found = extractPublicToken(sessions)
    if (!found) {
      throw new LinkNotCompleteError(
        `${sessions.length} session(s) started, none completed successfully.`
      )
    }

    const exchange = await client.itemPublicTokenExchange({ public_token: found.publicToken })
    const accessToken = exchange.data.access_token

    // Persist before returning: a storage failure surfaces here rather than as
    // a connection that looks linked but cannot be used.
    onAccessToken(accessToken)

    return {
      itemId: exchange.data.item_id,
      accessTokenRef: `plaid_at_${createHash('sha256').update(accessToken).digest('hex').slice(0, 16)}`,
      handle: input.handle,
      institution: found.institution,
      accountCount: found.accountCount,
    }
  } catch (err) {
    if (err instanceof LinkNotCompleteError) throw err
    // A Keychain or validation failure is not a Plaid error; reshaping it into
    // one would point the reader at the wrong system entirely.
    if (!isPlaidApiError(err)) throw err
    throw formatPlaidError(err)
  }
}
