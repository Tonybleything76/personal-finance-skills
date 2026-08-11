import { describe, it, expect, beforeEach, vi } from "vitest"

// The Keychain is mocked so these run on any machine and never touch the real
// login keychain. What is under test is the handle-to-token indirection, not
// Apple's `security` binary.
const store = vi.hoisted(() => new Map<string, string>())
// Simulates a Keychain that cannot be consulted at all — locked, or ACL denied
// — as distinct from one that is simply empty.
const keychain = vi.hoisted(() => ({ available: true }))

vi.mock("finance-core/credentials", () => ({
  readKeychain: (name: string) => (keychain.available ? store.get(name) ?? null : null),
  readKeychainResult: (name: string) => {
    if (!keychain.available) return { value: null, reason: "unavailable" }
    const v = store.get(name)
    return v === undefined ? { value: null, reason: "absent" } : { value: v, reason: null }
  },
  writeKeychain: (name: string, value: string) => {
    if (value.length === 0) throw new Error("empty")
    store.set(name, value)
  },
  deleteKeychain: (name: string) => store.delete(name),
  resolveSecret: (name: string) => {
    const v = store.get(name)
    if (v === undefined) throw new Error(`not found: ${name}`)
    return v
  },
}))

const {
  storeToken,
  resolveToken,
  listHandles,
  forgetToken,
  assertValidHandle,
  UnknownHandleError,
  KeychainUnavailableError,
} = await import("../src/token-store.js")

beforeEach(() => {
  store.clear()
  keychain.available = true
})

describe("an unreadable Keychain is not an empty one", () => {
  it("throws rather than reporting zero connections", () => {
    storeToken("chase-checking", "access-sandbox-1")
    keychain.available = false
    // The bug this guards: returning [] here renders as "0 linked accounts",
    // which is indistinguishable from the truth and sends the reader off to
    // re-link accounts that were never lost.
    expect(() => listHandles()).toThrow(KeychainUnavailableError)
  })

  it("still returns [] when the Keychain is readable and genuinely empty", () => {
    expect(listHandles()).toEqual([])
  })

  it("names the lock as the cause, not the accounts", () => {
    keychain.available = false
    expect(() => listHandles()).toThrow(/locked|denied/i)
  })
})

describe("handle validation", () => {
  it.each(["chase-checking", "amex", "a", "bank-1-2"])("accepts %s", (h) => {
    expect(() => assertValidHandle(h)).not.toThrow()
  })

  it.each([
    ["UPPERCASE", "uppercase is ambiguous as a Keychain account name"],
    ["-leading", "must start alphanumeric"],
    ["has space", "spaces"],
    ["has/slash", "path separators"],
    ["", "empty"],
    ["a".repeat(65), "too long"],
  ])("rejects %s", (h) => {
    expect(() => assertValidHandle(h)).toThrow(/Invalid handle/)
  })
})

describe("store and resolve", () => {
  it("round-trips a token through a handle", () => {
    storeToken("chase-checking", "access-sandbox-abc123")
    expect(resolveToken("chase-checking")).toBe("access-sandbox-abc123")
  })

  it("namespaces tokens so a handle cannot collide with an API credential", () => {
    storeToken("plaid-secret", "token-value")
    // PLAID_SECRET is the API credential; the handle must not overwrite it.
    expect(store.has("PLAID_SECRET")).toBe(false)
    expect([...store.keys()].some((k) => k.startsWith("PLAID_TOKEN_"))).toBe(true)
  })

  it("replaces the token when a handle is reused", () => {
    storeToken("amex", "first")
    storeToken("amex", "second")
    expect(resolveToken("amex")).toBe("second")
    expect(listHandles()).toEqual(["amex"])
  })

  it("refuses to store an empty token", () => {
    expect(() => storeToken("amex", "")).toThrow(/empty/i)
  })

  it("returns the handle, never anything derived from the token", () => {
    const returned = storeToken("chase-checking", "access-sandbox-abc123")
    expect(returned).toBe("chase-checking")
  })
})

describe("listing", () => {
  it("starts empty", () => {
    expect(listHandles()).toEqual([])
  })

  it("tracks handles and keeps them sorted and deduped", () => {
    storeToken("zeta", "t1")
    storeToken("alpha", "t2")
    storeToken("alpha", "t3")
    expect(listHandles()).toEqual(["alpha", "zeta"])
  })

  it("lists labels only — no token material", () => {
    storeToken("chase-checking", "access-sandbox-SECRET")
    expect(JSON.stringify(listHandles())).not.toContain("SECRET")
  })
})

describe("unknown handles", () => {
  it("throws UnknownHandleError naming the known handles", () => {
    storeToken("chase-checking", "t1")
    try {
      resolveToken("nonexistent")
      expect.unreachable("should have thrown")
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownHandleError)
      expect((err as Error).message).toContain("nonexistent")
      expect((err as Error).message).toContain("chase-checking")
    }
  })

  it("never puts token material in the error", () => {
    storeToken("chase-checking", "access-sandbox-SECRET")
    try {
      resolveToken("nope")
      expect.unreachable("should have thrown")
    } catch (err) {
      expect((err as Error).message).not.toContain("access-sandbox-SECRET")
    }
  })

  it("says none stored when there are no connections", () => {
    expect(() => resolveToken("anything")).toThrow(/none stored yet/)
  })
})

describe("forget", () => {
  it("removes the token and drops the handle from the index", () => {
    storeToken("amex", "t1")
    storeToken("chase-checking", "t2")
    expect(forgetToken("amex")).toBe(true)
    expect(listHandles()).toEqual(["chase-checking"])
    expect(() => resolveToken("amex")).toThrow(UnknownHandleError)
  })

  it("reports false for a handle that was not stored", () => {
    expect(forgetToken("never-existed")).toBe(false)
  })
})
