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

/**
 * Read a secret from the macOS login Keychain.
 *
 * Returns the stored value, or null if there is no such item. `security` exits
 * 44 when an item is absent, which execFileSync surfaces as a throw — absence
 * and failure are both "no value here", so both map to null.
 */
export function readKeychain(credentialName: string): string | null {
  try {
    const value = execFileSync(
      "security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", credentialName, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    )
    // `security -w` terminates the secret with a newline it did not store.
    const trimmed = value.replace(/\n$/, "")
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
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
 * Resolve a credential by name, or throw if it cannot be found.
 *
 * Precedence is Keychain first, environment second. The secure store is
 * authoritative: a stray `export` — inherited from a parent process, left over
 * in a shell rc file, or injected by something else on the box — cannot shadow
 * the real credential. The environment stays available as a deliberate escape
 * hatch for tests and one-off runs, but it never wins a contest.
 *
 * Throws CredentialError naming both sources checked. The message carries the
 * credential's NAME and where we looked, never what we found.
 */
export function resolveSecret(credentialName: string): string {
  const fromKeychain = readKeychain(credentialName)
  if (fromKeychain !== null) return fromKeychain

  const fromEnv = readEnv(credentialName)
  if (fromEnv !== null) return fromEnv

  throw new CredentialError(
    credentialName,
    `Credential ${credentialName} not found. Checked the macOS Keychain ` +
      `(service "${KEYCHAIN_SERVICE}", account "${credentialName}") and the ` +
      `environment variable ${credentialName}. ` +
      `Store it with: scripts/set-credential.sh ${credentialName}`
  )
}
