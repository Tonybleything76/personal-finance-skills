/**
 * Plaid access token storage, keyed by a non-secret handle.
 *
 * A Plaid access token is a long-lived credential granting read access to one
 * bank connection. The OpenClaw tools took it as a tool *input*, which meant the
 * model had to hold it to make a call — putting it in the conversation, in any
 * log of that conversation, and in every summary derived from it.
 *
 * Here the model passes a handle instead: "chase-checking". The handle is a
 * label with no secret content, safe to log and safe to appear in a transcript.
 * The server resolves it to the real token from the Keychain at call time, so
 * the token exists only inside this process.
 *
 * Handles are namespaced in the Keychain to keep them from colliding with the
 * API credentials (PLAID_CLIENT_ID and friends) filed under the same service.
 */
import {
  resolveSecret,
  writeKeychain,
  deleteKeychain,
  readKeychainResult,
} from "finance-core/credentials"

/** Keychain account prefix for stored item tokens. */
const HANDLE_PREFIX = "PLAID_TOKEN_"

/** Keychain account under which the handle index is kept. */
const INDEX_KEY = "PLAID_TOKEN_INDEX"

export class UnknownHandleError extends Error {
  constructor(handle: string, known: readonly string[]) {
    const list = known.length > 0 ? known.join(", ") : "none stored yet"
    super(
      `No Plaid connection stored under the handle "${handle}". ` +
      `Known handles: ${list}. ` +
      `Link an account first with plaid_exchange_token, which stores its access token under a handle.`
    )
    this.name = "UnknownHandleError"
  }
}

/**
 * Handles name a connection in conversation and become part of a Keychain
 * account name, so they are constrained to an unambiguous, injection-free set.
 */
export function assertValidHandle(handle: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(handle)) {
    throw new Error(
      `Invalid handle "${handle}". Use lowercase letters, digits and hyphens ` +
      `(1-64 chars), for example "chase-checking".`
    )
  }
}

function keyFor(handle: string): string {
  return `${HANDLE_PREFIX}${handle}`
}

export class KeychainUnavailableError extends Error {
  constructor() {
    super(
      "Could not read the Keychain, so the set of linked connections is unknown. " +
      "This is not the same as having none stored. The login Keychain may be locked, " +
      "or this process may have been denied access to the " +
      '"personal-finance-skills" service. Unlock it in Keychain Access and retry.'
    )
    this.name = "KeychainUnavailableError"
  }
}

/**
 * List known handles.
 *
 * The Keychain has no prefix search, so the set of handles is tracked in its
 * own item. This is an index of labels only — it holds no token material, and
 * it exists so an unknown handle can produce a useful error instead of a bare
 * "not found".
 *
 * Throws when the Keychain cannot be read at all. Returning [] there would be a
 * lie with the same shape as the truth: the caller renders "0 linked accounts"
 * and the reader concludes their accounts are gone rather than unreadable. A
 * genuinely empty index still returns [].
 */
export function listHandles(): string[] {
  const { value, reason } = readKeychainResult(INDEX_KEY)
  if (reason === "unavailable") throw new KeychainUnavailableError()
  if (value === null) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === "string") : []
  } catch {
    return []
  }
}

function saveIndex(handles: readonly string[]): void {
  const unique = [...new Set(handles)].sort()
  if (unique.length === 0) {
    // Remove the index rather than storing "[]", so forgetting the last
    // connection leaves no trace in the Keychain.
    deleteKeychain(INDEX_KEY)
    return
  }
  writeKeychain(INDEX_KEY, JSON.stringify(unique))
}

/**
 * Store an access token under a handle, replacing any existing one.
 *
 * Returns the handle so callers can echo it. Deliberately returns nothing
 * derived from the token: a caller that logs this result cannot leak it.
 */
export function storeToken(handle: string, accessToken: string): string {
  assertValidHandle(handle)
  if (accessToken.length === 0) {
    throw new Error("Refusing to store an empty Plaid access token")
  }

  writeKeychain(keyFor(handle), accessToken)
  saveIndex([...listHandles(), handle])
  return handle
}

/**
 * Resolve a handle to its access token.
 *
 * Throws UnknownHandleError — naming the handle and the known ones, never a
 * token — when nothing is stored.
 */
export function resolveToken(handle: string): string {
  assertValidHandle(handle)
  try {
    return resolveSecret(keyFor(handle))
  } catch {
    throw new UnknownHandleError(handle, listHandles())
  }
}

/** Forget a connection. Returns true if something was removed. */
export function forgetToken(handle: string): boolean {
  assertValidHandle(handle)
  const removed = deleteKeychain(keyFor(handle))
  saveIndex(listHandles().filter((h) => h !== handle))
  return removed
}
