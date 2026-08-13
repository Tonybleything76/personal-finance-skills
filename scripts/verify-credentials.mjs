#!/usr/bin/env node
/**
 * Check every stored credential against its provider.
 *
 *   node scripts/verify-credentials.mjs
 *   node scripts/verify-credentials.mjs PLAID_SECRET FRED_API_KEY   # a subset
 *
 * A stored credential is not a working one — it can be truncated on paste,
 * copied from the wrong environment, or expired. Each check is the cheapest
 * read-only call that still exercises authentication, so a pass means the key
 * genuinely works rather than merely existing.
 *
 * No secret value is ever printed, including on failure.
 */
import { resolveSecretOrNull } from "../extensions/finance-core/dist/credentials.js"

const GREEN = "\x1b[32m", YELLOW = "\x1b[33m", RED = "\x1b[31m", DIM = "\x1b[2m", RESET = "\x1b[0m"

/** Shape of a check result: { ok, detail } or { ok: false, detail, hint }. */
const checks = {
  /**
   * Plaid issues one client_id but a different secret per environment, and
   * nothing in the key says which. Probing both is how PLAID_ENV gets decided
   * rather than guessed.
   */
  PLAID_SECRET: async () => {
    const clientId = resolveSecretOrNull("PLAID_CLIENT_ID")
    const secret = resolveSecretOrNull("PLAID_SECRET")
    if (!clientId) return { ok: false, detail: "PLAID_CLIENT_ID is not stored — the pair is needed" }

    const envs = { sandbox: "https://sandbox.plaid.com", production: "https://production.plaid.com" }
    const working = []
    let lastCode = ""
    for (const [env, base] of Object.entries(envs)) {
      const res = await fetch(`${base}/institutions/get`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId, secret, count: 1, offset: 0, country_codes: ["US"] }),
      })
      if (res.ok) working.push(env)
      else lastCode = (await res.json().catch(() => ({}))).error_code ?? `HTTP ${res.status}`
    }
    if (working.length === 0) return { ok: false, detail: lastCode }
    return {
      ok: true,
      detail: `authenticated against ${working.join(" and ")}`,
      hint: `register plaid-connect with PLAID_ENV=${working[0]}`,
    }
  },

  PLAID_CLIENT_ID: async () => ({ ok: true, detail: "checked as part of PLAID_SECRET", skip: true }),

  FINNHUB_API_KEY: async (key) => {
    const res = await fetch(`https://finnhub.io/api/v1/quote?symbol=AAPL&token=${encodeURIComponent(key)}`)
    if (res.status === 401 || res.status === 403) return { ok: false, detail: `rejected (HTTP ${res.status})` }
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` }
    const body = await res.json()
    // Finnhub answers an unknown key with 401, but an empty quote means the
    // call worked and simply returned nothing — treat that as authenticated.
    return { ok: true, detail: body.c ? `AAPL quote ${body.c}` : "authenticated" }
  },

  FRED_API_KEY: async (key) => {
    const res = await fetch(
      `https://api.stlouisfed.org/fred/series?series_id=GDP&file_type=json&api_key=${encodeURIComponent(key)}`
    )
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      return { ok: false, detail: body.error_message ?? `HTTP ${res.status}` }
    }
    const body = await res.json()
    return { ok: true, detail: body.seriess?.[0]?.title ?? "authenticated" }
  },

  BLS_API_KEY: async (key) => {
    const res = await fetch("https://api.bls.gov/publicAPI/v2/timeseries/data/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seriesid: ["LNS14000000"], registrationkey: key }),
    })
    const body = await res.json().catch(() => ({}))
    if (body.status === "REQUEST_SUCCEEDED") return { ok: true, detail: "authenticated" }
    return { ok: false, detail: body.message?.[0] ?? body.status ?? `HTTP ${res.status}` }
  },

  /**
   * Alpha Vantage cannot be verified.
   *
   * Both GLOBAL_QUOTE and NEWS_SENTIMENT return real data for any non-empty
   * key — a deliberately invented string gets a full AAPL quote back. The only
   * input the API rejects is an empty or absent one. So a successful call
   * proves a key was *sent*, not that it is *valid*, and reporting that as a
   * pass would be a green light with nothing behind it.
   *
   * Reported as unverifiable rather than working, because the difference
   * matters when a tool later fails and this output is the thing being trusted.
   */
  ALPHA_VANTAGE_API_KEY: async (key) => {
    const res = await fetch(
      `https://www.alphavantage.co/query?function=NEWS_SENTIMENT&tickers=AAPL&limit=1&apikey=${encodeURIComponent(key)}`
    )
    const body = await res.json().catch(() => ({}))
    if (body["Error Message"]) return { ok: false, detail: body["Error Message"] }
    if (body["Note"] || body["Information"]) {
      return { ok: false, detail: String(body["Note"] ?? body["Information"]).slice(0, 120) }
    }
    if (body.feed) {
      return {
        unverifiable: true,
        detail: "endpoint answers any non-empty key, so validity cannot be confirmed here",
      }
    }
    return { ok: false, detail: "unrecognised response" }
  },

  X_API_BEARER_TOKEN: async (key) => {
    const res = await fetch("https://api.twitter.com/2/tweets/search/recent?query=test&max_results=10", {
      headers: { Authorization: `Bearer ${key}` },
    })
    // 401 means the token is wrong. 402 and 403 mean it is right but the plan
    // does not cover search — a distinction worth keeping, because one is fixed
    // by re-copying a key and the other by paying X.
    if (res.status === 401) return { ok: false, detail: "rejected — token invalid or expired" }
    if (res.status === 402 || res.status === 403) {
      return {
        ok: false,
        detail:
          `token is valid, but this X plan does not include search (HTTP ${res.status}). ` +
          `The three social_x_* tools need Basic or above.`,
      }
    }
    if (res.status === 429) return { ok: true, detail: "authenticated (rate limited right now)" }
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` }
    return { ok: true, detail: "authenticated" }
  },

  /**
   * Probes whichever account ALPACA_ENV names, defaulting to paper. /v2/account
   * is read-only and touches no orders — the point is to prove the key works,
   * not to move anything.
   */
  ALPACA_API_KEY: async (key) => {
    const secret = resolveSecretOrNull("ALPACA_API_SECRET")
    if (!secret) return { ok: false, detail: "ALPACA_API_SECRET is not stored — the pair is needed" }
    const live = process.env.ALPACA_ENV === "live"
    const base = live ? "https://api.alpaca.markets" : "https://paper-api.alpaca.markets"
    const res = await fetch(`${base}/v2/account`, {
      headers: { "APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret },
    })
    if (res.status === 401 || res.status === 403) {
      return { ok: false, detail: `rejected by the ${live ? "live" : "paper"} endpoint (HTTP ${res.status})` }
    }
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` }
    const body = await res.json()
    return { ok: true, detail: `${live ? "LIVE" : "paper"} account ${body.status}, buying power $${body.buying_power}` }
  },

  ALPACA_API_SECRET: async () => ({ ok: true, detail: "checked as part of ALPACA_API_KEY", skip: true }),

  QUIVER_API_KEY: async (key) => {
    const res = await fetch("https://api.quiverquant.com/beta/live/congresstrading", {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    })
    if (res.status === 401 || res.status === 403) return { ok: false, detail: `rejected (HTTP ${res.status})` }
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` }
    return { ok: true, detail: "authenticated" }
  },
}

const requested = process.argv.slice(2)
const names = requested.length > 0 ? requested : Object.keys(checks)

const unknown = names.filter((n) => !(n in checks))
if (unknown.length > 0) {
  console.error(`No check defined for: ${unknown.join(", ")}`)
  console.error(`Known: ${Object.keys(checks).join(", ")}`)
  process.exit(1)
}

console.log("\nChecking stored credentials against their providers...\n")

let failures = 0
let checked = 0
let unverifiable = 0
const hints = []

for (const name of names) {
  const key = resolveSecretOrNull(name)
  if (key === null) {
    console.log(`  ${DIM}not stored${RESET}  ${name}`)
    continue
  }

  let result
  try {
    result = await checks[name](key)
  } catch (err) {
    result = { ok: false, detail: `could not reach provider: ${err.message}` }
  }

  if (result.skip) continue
  checked += 1

  if (result.unverifiable) {
    unverifiable += 1
    console.log(`  ${YELLOW}unknown${RESET}     ${name.padEnd(24)} ${DIM}${result.detail}${RESET}`)
  } else if (result.ok) {
    console.log(`  ${GREEN}works${RESET}       ${name.padEnd(24)} ${DIM}${result.detail}${RESET}`)
    if (result.hint) hints.push(`${name}: ${result.hint}`)
  } else {
    failures += 1
    console.log(`  ${RED}FAILS${RESET}       ${name.padEnd(24)} ${result.detail}`)
  }
}

console.log()
if (hints.length > 0) {
  for (const hint of hints) console.log(`  ${YELLOW}note${RESET}  ${hint}`)
  console.log()
}

const suffix = unverifiable > 0 ? ` (${unverifiable} could not be checked)` : ""

if (checked === 0) {
  console.log("Nothing stored yet. Run: scripts/setup-credentials.sh")
} else if (failures > 0) {
  console.log(`${failures} of ${checked} failed${suffix}. Re-store one with: scripts/set-credential.sh NAME`)
} else {
  console.log(`All ${checked - unverifiable} verifiable credential(s) work${suffix}.`)
}

process.exit(failures > 0 ? 1 : 0)
