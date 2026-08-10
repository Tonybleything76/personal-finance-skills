import { describe, it, expect, beforeEach, vi } from "vitest"

// The credential layer is mocked so these tests describe buildConfig's own
// behaviour rather than the state of whoever's Keychain happens to run them.
const keychain = vi.hoisted(() => new Map<string, string>())

vi.mock("finance-core/credentials", () => ({
  resolveSecret: (name: string) => {
    const stored = keychain.get(name) ?? process.env[name]
    if (!stored) throw new Error(`Credential ${name} not found`)
    return stored
  },
}))

const { buildConfig, resolveEnv, describeConfig, LiveTradingConfigError } =
  await import("../src/config.js")

beforeEach(() => {
  keychain.clear()
  keychain.set("ALPACA_API_KEY", "key")
  keychain.set("ALPACA_API_SECRET", "secret")
})

describe("resolveEnv", () => {
  // This one string decides whether an order reaches a simulator or a
  // brokerage, so the default is the harmless one and anything unrecognised
  // is refused rather than guessed at.

  it("defaults to paper when unset", () => {
    expect(resolveEnv(undefined)).toBe("paper")
    expect(resolveEnv("")).toBe("paper")
  })

  it("accepts the two real values", () => {
    expect(resolveEnv("paper")).toBe("paper")
    expect(resolveEnv("live")).toBe("live")
  })

  it.each(["Live", "LIVE", "production", "prod", "real", "true"])(
    "refuses %s rather than falling back to a default",
    (value) => {
      expect(() => resolveEnv(value)).toThrow(LiveTradingConfigError)
    },
  )
})

describe("buildConfig", () => {
  it("points at the paper endpoint by default", () => {
    const config = buildConfig({})
    expect(config.env).toBe("paper")
    expect(config.baseUrl).toBe("https://paper-api.alpaca.markets")
  })

  it("points at the live endpoint when asked, given a ceiling", () => {
    const config = buildConfig({ env: "live", maxOrderNotional: "500" })
    expect(config.baseUrl).toBe("https://api.alpaca.markets")
  })

  it("resolves credentials from the Keychain", () => {
    keychain.set("ALPACA_API_KEY", "from-keychain")
    expect(buildConfig({}).apiKey).toBe("from-keychain")
  })

  it("throws when a credential is missing, since no tool works without it", () => {
    keychain.delete("ALPACA_API_SECRET")
    delete process.env.ALPACA_API_SECRET
    expect(() => buildConfig({})).toThrow(/ALPACA_API_SECRET/)
  })

  describe("live trading requires a stated ceiling", () => {
    it("refuses live with no caps at all", () => {
      expect(() => buildConfig({ env: "live" })).toThrow(LiveTradingConfigError)
      expect(() => buildConfig({ env: "live" })).toThrow(/requires an order ceiling/)
    })

    it("accepts live with a notional cap", () => {
      expect(buildConfig({ env: "live", maxOrderNotional: "1000" }).maxOrderNotional).toBe(1000)
    })

    it("accepts live with a quantity cap", () => {
      expect(buildConfig({ env: "live", maxOrderQty: "10" }).maxOrderQty).toBe(10)
    })

    it("does not impose the requirement on paper", () => {
      // Paper money has no ceiling worth defending.
      expect(() => buildConfig({ env: "paper" })).not.toThrow()
    })
  })

  describe("cap parsing", () => {
    it.each(["0", "-5", "abc", "NaN"])("rejects %s as a cap", (value) => {
      expect(() => buildConfig({ maxOrderNotional: value })).toThrow(LiveTradingConfigError)
    })

    it("treats an empty string as unset", () => {
      expect(buildConfig({ maxOrderNotional: "" }).maxOrderNotional).toBeUndefined()
    })

    it("accepts a fractional notional cap", () => {
      expect(buildConfig({ maxOrderNotional: "250.50" }).maxOrderNotional).toBe(250.5)
    })
  })
})

describe("describeConfig", () => {
  it("says LIVE and real money for the live account", () => {
    const text = describeConfig(buildConfig({ env: "live", maxOrderNotional: "500" }))
    expect(text).toContain("LIVE")
    expect(text).toContain("real money")
    expect(text).toContain("$500")
  })

  it("says paper and simulated money otherwise", () => {
    const text = describeConfig(buildConfig({}))
    expect(text).toContain("paper")
    expect(text).toContain("simulated money")
  })

  it("names the absence of a ceiling explicitly", () => {
    expect(describeConfig(buildConfig({}))).toContain("no order ceiling")
  })

  it("never includes the API key or secret", () => {
    keychain.set("ALPACA_API_KEY", "super-secret-key")
    keychain.set("ALPACA_API_SECRET", "super-secret-secret")
    const text = describeConfig(buildConfig({}))
    expect(text).not.toContain("super-secret")
  })
})
