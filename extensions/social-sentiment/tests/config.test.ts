import { describe, it, expect, vi, beforeEach } from "vitest"

// The credential layer is mocked so these tests describe buildConfig's own
// behaviour rather than the state of whoever's Keychain happens to run them.
// Without this, a real stored QUIVER_API_KEY would fail the "returns null"
// cases — a test that breaks on real configuration is worse than no test.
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

  it("returns null tokens when env vars are not set", () => {
    const config = buildConfig({})

    expect(config.xApiBearerToken).toBeNull()
    expect(config.quiverApiKey).toBeNull()
    expect(config.stocktwitsBaseUrl).toBe("https://api.stocktwits.com/api/2")
    expect(config.xApiBaseUrl).toBe("https://api.twitter.com/2")
    expect(config.quiverBaseUrl).toBe("https://api.quiverquant.com/beta/live")
  })

  it("reads X bearer token from default env var", () => {
    vi.stubEnv("X_API_BEARER_TOKEN", "my-x-token")

    const config = buildConfig({})

    expect(config.xApiBearerToken).toBe("my-x-token")
  })

  it("reads X bearer token from custom env var", () => {
    vi.stubEnv("CUSTOM_X_TOKEN", "custom-x-token")

    const config = buildConfig({ xApiBearerTokenEnv: "CUSTOM_X_TOKEN" })

    expect(config.xApiBearerToken).toBe("custom-x-token")
  })

  it("reads Quiver API key from default env var", () => {
    vi.stubEnv("QUIVER_API_KEY", "my-quiver-key")

    const config = buildConfig({})

    expect(config.quiverApiKey).toBe("my-quiver-key")
  })

  it("reads Quiver API key from custom env var", () => {
    vi.stubEnv("CUSTOM_QUIVER_KEY", "custom-quiver-key")

    const config = buildConfig({ quiverApiKeyEnv: "CUSTOM_QUIVER_KEY" })

    expect(config.quiverApiKey).toBe("custom-quiver-key")
  })

  it("returns null when custom env var names point to unset vars", () => {
    const config = buildConfig({
      xApiBearerTokenEnv: "NONEXISTENT_X_VAR",
      quiverApiKeyEnv: "NONEXISTENT_QUIVER_VAR",
    })

    expect(config.xApiBearerToken).toBeNull()
    expect(config.quiverApiKey).toBeNull()
  })

  it("sets all base URLs correctly regardless of env vars", () => {
    const config = buildConfig({})

    expect(config.stocktwitsBaseUrl).toBe("https://api.stocktwits.com/api/2")
    expect(config.xApiBaseUrl).toBe("https://api.twitter.com/2")
    expect(config.quiverBaseUrl).toBe("https://api.quiverquant.com/beta/live")
  })

  it("reads credentials from the Keychain", () => {
    keychain.set("X_API_BEARER_TOKEN", "keychain-x-token")

    expect(buildConfig({}).xApiBearerToken).toBe("keychain-x-token")
  })

  it("prefers the Keychain over the environment", () => {
    keychain.set("QUIVER_API_KEY", "from-keychain")
    vi.stubEnv("QUIVER_API_KEY", "from-env")

    // A stray export must not shadow the stored credential.
    expect(buildConfig({}).quiverApiKey).toBe("from-keychain")
  })
})

describe("configuredProviders", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    keychain.clear()
  })

  it("reports both missing when nothing is configured", () => {
    const { configured, missing } = configuredProviders(buildConfig({}))

    expect(configured).toEqual([])
    expect(missing).toEqual(["X_API_BEARER_TOKEN", "QUIVER_API_KEY"])
  })

  it("splits configured from missing", () => {
    vi.stubEnv("X_API_BEARER_TOKEN", "x")

    const { configured, missing } = configuredProviders(buildConfig({}))

    expect(configured).toEqual(["X_API_BEARER_TOKEN"])
    expect(missing).toEqual(["QUIVER_API_KEY"])
  })

  it("never includes a credential value", () => {
    vi.stubEnv("QUIVER_API_KEY", "super-secret-value")

    const report = configuredProviders(buildConfig({}))

    expect(JSON.stringify(report)).not.toContain("super-secret-value")
  })
})
