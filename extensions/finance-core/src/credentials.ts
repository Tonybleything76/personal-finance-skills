/**
 * Credential resolution for the personal finance skill ecosystem.
 *
 * Secrets live in the macOS login Keychain, not in shell rc files. The Keychain
 * is encrypted at rest, unlocked per-user, and unreadable by other accounts on
 * the machine. An `export` in ~/.zshrc is plaintext on disk and inherited by
 * every process the shell ever spawns.
 *
 * Credentials are keyed by the same env var names the extension configs already
 * pass around (PLAID_SECRET, ALPACA_API_SECRET, ...), so this is a drop-in
 * replacement for `process.env[name]` at each call site.
 *
 * Store one with:  scripts/set-credential.sh PLAID_SECRET
 *
 * Nothing in this module logs or stringifies a resolved value. Errors name the
 * credential and where we looked, never what we found.
 */
import { execFileSync } from "node:child_process"

/** Keychain generic-password service under which all secrets are filed. */
export const KEYCHAIN_SERVICE = "personal-finance-skills"

export class CredentialError extends Error {
  readonly credentialName: string

  constructor(credentialName: string, message: string) {
    super(message)
    this.name = "CredentialError"
    this.credentialName = credentialName
  }
}

/** Why a Keychain read produced no value. */
export type KeychainAbsenceReason =
  /** The Keychain was consulted and holds no such item. */
  | "absent"
  /** The Keychain could not be consulted: locked, ACL denied, `security` missing. */
  | "unavailable"

export type KeychainRead =
  | { value: string; reason: null }
  | { value: null; reason: KeychainAbsenceReason }

/**
 * Read a secret from the Keychain, reporting WHY when there is no value.
 *
 * `security` exits 44 for "item not found" and uses other codes for real
 * failures. Collapsing those into a single null is what lets a locked Keychain
 * or a denied ACL prompt read back as "nothing is stored" — a caller counting
 * results then reports a confident, wrong zero. Callers that render a count to
 * a human need the distinction; callers that only want the value do not.
 */
export function readKeychainResult(credentialName: string): KeychainRead {
  let raw: string
  try {
    raw = execFileSync(
      "security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", credentialName, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    )
  } catch (err) {
    // A spawn failure (ENOENT) carries no status at all, which is squarely a
    // "could not consult" rather than a "not there".
    const status = (err as { status?: number }).status
    return { value: null, reason: status === 44 ? "absent" : "unavailable" }
  }

  // `security -w` terminates the secret with a newline it did not store.
  const trimmed = raw.replace(/\n$/, "")
  return trimmed.length > 0 ? { value: trimmed, reason: null } : { value: null, reason: "absent" }
}

/**
 * Read a secret from the macOS login Keychain.
 *
 * Returns the stored value, or null if it could not be read for any reason.
 * Use readKeychainResult where absence and unreadability must be told apart.
 */
export function readKeychain(credentialName: string): string | null {
  return readKeychainResult(credentialName).value
}

/**
 * Read a secret from the process environment.
 *
 * Treats empty string as absent — an exported-but-blank var is a
 * misconfiguration, not a credential.
 */
export function readEnv(credentialName: string): string | null {
  const value = process.env[credentialName]
  return value !== undefined && value.length > 0 ? value : null
}

/**
 * Write a secret to the macOS login Keychain, replacing any existing value.
 *
 * Used for credentials the system obtains at runtime rather than from the user
 * — chiefly OAuth-style access tokens, which arrive from an exchange call and
 * must be persisted somewhere they will not end up in a log or a transcript.
 *
 * The value is passed to `security` as an argv element rather than through a
 * shell, so it is never parsed by a shell and never appears in shell history.
 * It is briefly visible in this process's own argv; that is a deliberate
 * trade against the alternative of writing it to a temporary file.
 */
export function writeKeychain(credentialName: string, value: string): void {
  if (value.length === 0) {
    throw new CredentialError(credentialName, `Refusing to store an empty value for ${credentialName}`)
  }

  try {
    execFileSync(
      "security",
      [
        "add-generic-password",
        "-s", KEYCHAIN_SERVICE,
        "-a", credentialName,
        "-w", value,
        "-U", // update in place rather than failing on an existing item
        "-l", `${KEYCHAIN_SERVICE}: ${credentialName}`,
      ],
      { stdio: ["ignore", "ignore", "ignore"] }
    )
  } catch {
    // The thrown error could carry the argv, and the argv carries the secret.
    // Replace it with one that cannot.
    throw new CredentialError(
      credentialName,
      `Failed to write ${credentialName} to the Keychain (service "${KEYCHAIN_SERVICE}")`
    )
  }
}

/**
 * Remove a secret from the Keychain. Returns true if an item was deleted.
 */
export function deleteKeychain(credentialName: string): boolean {
  try {
    execFileSync(
      "security",
      ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", credentialName],
      { stdio: ["ignore", "ignore", "ignore"] }
    )
    return true
  } catch {
    return false
  }
}

/**
 * Resolve a credential by name, or return null if it cannot be found.
 *
 * Precedence is Keychain first, environment second. The secure store is
 * authoritative: a stray `export` — inherited from a parent process, left over
 * in a shell rc file, or injected by something else on the box — cannot shadow
 * the real credential. The environment stays available as a deliberate escape
 * hatch for tests and one-off runs, but it never wins a contest.
 *
 * Use this for credentials that are genuinely optional — an extension that
 * exposes ten tools across five providers should still start, and still serve
 * the tools it can, when only two providers are configured. Use resolveSecret
 * where the credential is required and absence should stop the call.
 */
export function resolveSecretOrNull(credentialName: string): string | null {
  return readKeychain(credentialName) ?? readEnv(credentialName)
}

/**
 * Resolve a credential by name, or throw if it cannot be found.
 *
 * Same precedence as resolveSecretOrNull, but absence is an error rather than
 * a null — for credentials without which the caller cannot proceed at all.
 *
 * Throws CredentialError naming both sources checked. The message carries the
 * credential's NAME and where we looked, never what we found.
 */
export function resolveSecret(credentialName: string): string {
  const resolved = resolveSecretOrNull(credentialName)
  if (resolved !== null) return resolved

  throw new CredentialError(
    credentialName,
    `Credential ${credentialName} not found. Checked the macOS Keychain ` +
      `(service "${KEYCHAIN_SERVICE}", account "${credentialName}") and the ` +
      `environment variable ${credentialName}. ` +
      `Store it with: scripts/set-credential.sh ${credentialName}`
  )
}
