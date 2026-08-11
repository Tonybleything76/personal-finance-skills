import { describe, it, expect, beforeEach, vi } from "vitest"

// Keychain mocked, as elsewhere in this suite: what is under test is which
// credential name gets looked up for a given environment, not Apple's binary.
const store = vi.hoisted(() => new Map<string, string>())

vi.mock("finance-core/credentials", () => ({
  resolveSecret: (name: string) => {
    const v = store.get(name)
    if (v === undefined) throw new Error(`not found: ${name}`)
    return v
  },
}))

const { buildPlaidConfig, secretNameForEnv } = await import("../src/config.js")

beforeEach(() => {
  store.clear()
  store.set("PLAID_CLIENT_ID", "client-id-value")
})

describe("secretNameForEnv", () => {
  it.each([
    ["sandbox", "PLAID_SECRET_SANDBOX"],
    ["production", "PLAID_SECRET_PRODUCTION"],
  ] as const)("maps %s to %s", (env, expected) => {
    expect(secretNameForEnv(env)).toBe(expected)
  })
})

describe("buildPlaidConfig secret resolution", () => {
  it("reads the sandbox secret when no environment is given", () => {
    store.set("PLAID_SECRET_SANDBOX", "sandbox-secret")
    expect(buildPlaidConfig({}).secret).toBe("sandbox-secret")
  })

  it("reads the production secret when pointed at production", () => {
    store.set("PLAID_SECRET_PRODUCTION", "production-secret")
    expect(buildPlaidConfig({ plaidEnv: "production" }).secret).toBe("production-secret")
  })

  it("keeps the two environments independent", () => {
    store.set("PLAID_SECRET_SANDBOX", "sandbox-secret")
    store.set("PLAID_SECRET_PRODUCTION", "production-secret")
    expect(buildPlaidConfig({ plaidEnv: "sandbox" }).secret).toBe("sandbox-secret")
    expect(buildPlaidConfig({ plaidEnv: "production" }).secret).toBe("production-secret")
  })

  // The point of having no fallback: a sandbox secret sent to the production
  // host would fail as an opaque Plaid auth error on the first real call.
  // Failing here instead names the credential that is missing.
  it("refuses to fall back to the sandbox secret in production", () => {
    store.set("PLAID_SECRET_SANDBOX", "sandbox-secret")
    expect(() => buildPlaidConfig({ plaidEnv: "production" }))
      .toThrow(/PLAID_SECRET_PRODUCTION/)
  })

  it("names the credential and the environment when the secret is missing", () => {
    expect(() => buildPlaidConfig({ plaidEnv: "production" }))
      .toThrow(/Plaid Secret \(production\)/)
  })

  it("still honours an explicit plaidSecretEnv override", () => {
    store.set("CUSTOM_SECRET_NAME", "custom-secret")
    expect(buildPlaidConfig({ plaidSecretEnv: "CUSTOM_SECRET_NAME" }).secret).toBe("custom-secret")
  })
})
