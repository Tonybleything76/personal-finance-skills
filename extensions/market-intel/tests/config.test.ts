import { describe, it, expect, vi, beforeEach } from "vitest"

// The credential layer is mocked so these tests describe buildConfig's own
// behaviour rather than the state of whoever's Keychain happens to run them.
// Without this, storing FINNHUB_API_KEY on the machine would fail the
// "returns null keys" case — a test that breaks on real configuration is worse
// than no test.
const keychain = vi.hoisted(() => new Map<string, string>())

vi.mock("finance-core/credentials", () => ({
  // Mirrors the real precedence: Keychain first, environment second.
  resolveSecretOrNull: (name: string) => {
    const stored = keychain.get(name)
    if (stored !== undefined) return stored
    const env = process.env[name]
    return env !== undefined && env.length > 0 ? env : null
  },
}))

const { buildConfig, configuredProviders } = await import("../src/config.ts")

describe("buildConfig", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    keychain.clear()
  })

  it("returns null keys when nothing is configured", () => {
    const config = buildConfig({})

    expect(config.finnhubApiKey).toBeNull()
    expect(config.fredApiKey).toBeNull()
    expect(config.blsApiKey).toBeNull()
    expect(config.alphaVantageApiKey).toBeNull()
  })

  it("reads API keys from default env var names", () => {
    vi.stubEnv("FINNHUB_API_KEY", "fh-key")
    vi.stubEnv("FRED_API_KEY", "fred-key")
    vi.stubEnv("BLS_API_KEY", "bls-key")
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "av-key")

    const config = buildConfig({})

    expect(config.finnhubApiKey).toBe("fh-key")
    expect(config.fredApiKey).toBe("fred-key")
    expect(config.blsApiKey).toBe("bls-key")
    expect(config.alphaVantageApiKey).toBe("av-key")
  })

  it("reads API keys from custom env var names", () => {
    vi.stubEnv("MY_FH_KEY", "custom-fh")
    vi.stubEnv("MY_FRED_KEY", "custom-fred")
    vi.stubEnv("MY_BLS_KEY", "custom-bls")
    vi.stubEnv("MY_AV_KEY", "custom-av")

    const config = buildConfig({
      finnhubApiKeyEnv: "MY_FH_KEY",
      fredApiKeyEnv: "MY_FRED_KEY",
      blsApiKeyEnv: "MY_BLS_KEY",
      alphaVantageApiKeyEnv: "MY_AV_KEY",
    })

    expect(config.finnhubApiKey).toBe("custom-fh")
    expect(config.fredApiKey).toBe("custom-fred")
    expect(config.blsApiKey).toBe("custom-bls")
    expect(config.alphaVantageApiKey).toBe("custom-av")
  })

  it("reads API keys from the Keychain", () => {
    keychain.set("FINNHUB_API_KEY", "keychain-fh")

    expect(buildConfig({}).finnhubApiKey).toBe("keychain-fh")
  })

  it("prefers the Keychain over the environment", () => {
    keychain.set("FRED_API_KEY", "from-keychain")
    vi.stubEnv("FRED_API_KEY", "from-env")

    // A stray export must not shadow the stored credential.
    expect(buildConfig({}).fredApiKey).toBe("from-keychain")
  })

  it("sets correct default base URLs", () => {
    const config = buildConfig({})

    expect(config.finnhubBaseUrl).toBe("https://finnhub.io/api/v1")
    expect(config.fredBaseUrl).toBe("https://api.stlouisfed.org/fred")
    expect(config.blsBaseUrl).toBe("https://api.bls.gov/publicAPI/v2")
    expect(config.alphaVantageBaseUrl).toBe("https://www.alphavantage.co/query")
    expect(config.secEdgarBaseUrl).toBe("https://efts.sec.gov/LATEST")
  })

  it("uses default SEC EDGAR user agent when not provided", () => {
    const config = buildConfig({})

    expect(config.secEdgarUserAgent).toBe(
      "PersonalFinanceSkill/1.0 (contact@example.com)"
    )
  })

  it("uses custom SEC EDGAR user agent when provided", () => {
    const config = buildConfig({
      secEdgarUserAgent: "MyApp/2.0 (me@company.com)",
    })

    expect(config.secEdgarUserAgent).toBe("MyApp/2.0 (me@company.com)")
  })

  it("reads the SEC EDGAR user agent from the environment", () => {
    vi.stubEnv("SEC_EDGAR_USER_AGENT", "FromEnv/1.0 (env@company.com)")

    expect(buildConfig({}).secEdgarUserAgent).toBe("FromEnv/1.0 (env@company.com)")
  })

  it("supports partial configuration", () => {
    vi.stubEnv("FINNHUB_API_KEY", "fh-only")

    const config = buildConfig({})

    expect(config.finnhubApiKey).toBe("fh-only")
    expect(config.fredApiKey).toBeNull()
    expect(config.blsApiKey).toBeNull()
    expect(config.alphaVantageApiKey).toBeNull()
  })
})

describe("configuredProviders", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    keychain.clear()
  })

  it("reports everything missing when nothing is configured", () => {
    const { configured, missing } = configuredProviders(buildConfig({}))

    expect(configured).toEqual([])
    expect(missing).toEqual([
      "FINNHUB_API_KEY",
      "FRED_API_KEY",
      "BLS_API_KEY",
      "ALPHA_VANTAGE_API_KEY",
    ])
  })

  it("splits configured from missing", () => {
    vi.stubEnv("FINNHUB_API_KEY", "fh")
    keychain.set("BLS_API_KEY", "bls")

    const { configured, missing } = configuredProviders(buildConfig({}))

    expect(configured).toEqual(["FINNHUB_API_KEY", "BLS_API_KEY"])
    expect(missing).toEqual(["FRED_API_KEY", "ALPHA_VANTAGE_API_KEY"])
  })

  it("never includes a key value", () => {
    vi.stubEnv("FINNHUB_API_KEY", "super-secret-value")

    const { configured, missing } = configuredProviders(buildConfig({}))

    expect(JSON.stringify({ configured, missing })).not.toContain("super-secret-value")
  })
})
