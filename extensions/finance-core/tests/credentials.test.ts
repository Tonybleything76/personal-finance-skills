import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"

// The Keychain is mocked rather than exercised for real: these tests must pass
// on a machine with an empty Keychain, on CI, and on a non-macOS box. What is
// under test is the precedence rule and the error contract, not Apple's
// `security` binary.
const execFileSync = vi.hoisted(() => vi.fn())
vi.mock("node:child_process", () => ({ execFileSync }))

const {
  resolveSecret,
  resolveSecretOrNull,
  readKeychain,
  readKeychainResult,
  readEnv,
  CredentialError,
  KEYCHAIN_SERVICE,
} = await import("../src/credentials.js")

/** Make the mocked Keychain hold exactly these credentials. */
function keychainContains(items: Record<string, string>) {
  execFileSync.mockImplementation((_cmd: string, args: readonly string[]) => {
    const account = args[args.indexOf("-a") + 1]
    if (account in items) return items[account] + "\n"
    // `security` exits 44 when an item is absent; execFileSync surfaces a throw.
    throw Object.assign(new Error("SecKeychainSearchCopyNext: not found"), { status: 44 })
  })
}

const ORIGINAL_ENV = process.env

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV }
  execFileSync.mockReset()
  keychainContains({})
})

afterEach(() => {
  process.env = ORIGINAL_ENV
})

describe("readKeychain", () => {
  it("returns a stored value with the trailing newline stripped", () => {
    keychainContains({ PLAID_SECRET: "fake-plaid-secret" })
    expect(readKeychain("PLAID_SECRET")).toBe("fake-plaid-secret")
  })

  it("queries the shared service name and the credential as the account", () => {
    keychainContains({ PLAID_SECRET: "fake-plaid-secret" })
    readKeychain("PLAID_SECRET")
    const [cmd, args] = execFileSync.mock.calls[0]
    expect(cmd).toBe("security")
    expect(args).toEqual([
      "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", "PLAID_SECRET", "-w",
    ])
  })

  it("returns null when the item is absent", () => {
    expect(readKeychain("NOT_THERE")).toBeNull()
  })

  it("returns null when the stored value is empty", () => {
    keychainContains({ BLANK: "" })
    expect(readKeychain("BLANK")).toBeNull()
  })

  it("passes arguments as an array so a hostile name cannot reach a shell", () => {
    keychainContains({})
    readKeychain("EVIL; rm -rf /")
    const [, args] = execFileSync.mock.calls[0]
    expect(args).toContain("EVIL; rm -rf /")
    expect(args.join(" ")).not.toMatch(/^sh |^bash /)
  })
})

describe("readKeychainResult tells absence apart from unreadability", () => {
  /** `security` failing for a reason other than "no such item". */
  function keychainFails(err: Error) {
    execFileSync.mockImplementation(() => {
      throw err
    })
  }

  it("reports a found value with no absence reason", () => {
    keychainContains({ PLAID_SECRET: "fake-plaid-secret" })
    expect(readKeychainResult("PLAID_SECRET")).toEqual({
      value: "fake-plaid-secret",
      reason: null,
    })
  })

  it("reports exit 44 as absent", () => {
    expect(readKeychainResult("NOT_THERE")).toEqual({ value: null, reason: "absent" })
  })

  it("reports a locked or denied Keychain as unavailable, not absent", () => {
    // 51 is authorization-denied territory; any non-44 status means `security`
    // could not answer the question rather than answering it "no".
    keychainFails(Object.assign(new Error("User interaction is not allowed."), { status: 51 }))
    expect(readKeychainResult("PLAID_SECRET")).toEqual({ value: null, reason: "unavailable" })
  })

  it("reports a missing `security` binary as unavailable", () => {
    // A spawn failure carries a string code and no numeric status at all.
    keychainFails(Object.assign(new Error("spawn security ENOENT"), { code: "ENOENT" }))
    expect(readKeychainResult("PLAID_SECRET")).toEqual({ value: null, reason: "unavailable" })
  })

  it("reports an item stored empty as absent", () => {
    keychainContains({ BLANK: "" })
    expect(readKeychainResult("BLANK")).toEqual({ value: null, reason: "absent" })
  })

  it("keeps readKeychain collapsing every no-value case to null", () => {
    keychainFails(Object.assign(new Error("User interaction is not allowed."), { status: 51 }))
    expect(readKeychain("PLAID_SECRET")).toBeNull()
  })
})

describe("readEnv", () => {
  it("returns the value when set", () => {
    process.env.FRED_API_KEY = "from-env"
    expect(readEnv("FRED_API_KEY")).toBe("from-env")
  })

  it("returns null when unset", () => {
    delete process.env.FRED_API_KEY
    expect(readEnv("FRED_API_KEY")).toBeNull()
  })

  it("treats an empty string as absent, not as a credential", () => {
    process.env.FRED_API_KEY = ""
    expect(readEnv("FRED_API_KEY")).toBeNull()
  })
})

describe("resolveSecret precedence", () => {
  it("prefers the Keychain when a credential exists in both places", () => {
    // The whole point of the module: a stray export must not shadow the
    // authoritative secure store.
    keychainContains({ ALPACA_API_SECRET: "from-keychain" })
    process.env.ALPACA_API_SECRET = "from-env-should-lose"
    expect(resolveSecret("ALPACA_API_SECRET")).toBe("from-keychain")
  })

  it("falls back to the environment when the Keychain has no entry", () => {
    process.env.ALPACA_API_SECRET = "from-env"
    expect(resolveSecret("ALPACA_API_SECRET")).toBe("from-env")
  })

  it("does not fall back to an empty env var", () => {
    process.env.ALPACA_API_SECRET = ""
    expect(() => resolveSecret("ALPACA_API_SECRET")).toThrow(CredentialError)
  })
})

describe("resolveSecretOrNull", () => {
  // For credentials that are genuinely optional — an extension spanning several
  // providers should still serve the tools it can when only some are set up.

  it("applies the same Keychain-first precedence", () => {
    keychainContains({ FRED_API_KEY: "from-keychain" })
    process.env.FRED_API_KEY = "from-env-should-lose"
    expect(resolveSecretOrNull("FRED_API_KEY")).toBe("from-keychain")
  })

  it("falls back to the environment", () => {
    process.env.FRED_API_KEY = "from-env"
    expect(resolveSecretOrNull("FRED_API_KEY")).toBe("from-env")
  })

  it("returns null instead of throwing when absent", () => {
    expect(resolveSecretOrNull("FRED_API_KEY")).toBeNull()
  })

  it("treats an empty env var as absent", () => {
    process.env.FRED_API_KEY = ""
    expect(resolveSecretOrNull("FRED_API_KEY")).toBeNull()
  })
})

describe("resolveSecret error contract", () => {
  it("throws CredentialError carrying the credential name", () => {
    try {
      resolveSecret("QUIVER_API_KEY")
      expect.unreachable("should have thrown")
    } catch (err) {
      expect(err).toBeInstanceOf(CredentialError)
      expect((err as InstanceType<typeof CredentialError>).credentialName).toBe("QUIVER_API_KEY")
    }
  })

  it("names every source checked and how to fix it", () => {
    expect(() => resolveSecret("QUIVER_API_KEY")).toThrow(/Keychain/)
    expect(() => resolveSecret("QUIVER_API_KEY")).toThrow(/environment variable/)
    expect(() => resolveSecret("QUIVER_API_KEY")).toThrow(/set-credential\.sh QUIVER_API_KEY/)
  })

  it("never puts a credential value in the error message", () => {
    keychainContains({ OTHER_SECRET: "keychain-secret-value" })
    process.env.UNRELATED_SECRET = "env-secret-value"
    try {
      resolveSecret("MISSING_ONE")
      expect.unreachable("should have thrown")
    } catch (err) {
      const message = (err as Error).message
      expect(message).not.toContain("keychain-secret-value")
      expect(message).not.toContain("env-secret-value")
    }
  })
})
