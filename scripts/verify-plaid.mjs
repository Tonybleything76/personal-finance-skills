#!/usr/bin/env node
/**
 * Verify the stored Plaid credentials and report which environment they belong to.
 *
 *   node scripts/verify-plaid.mjs
 *
 * Plaid issues one client_id but a *different secret per environment*. Nothing
 * in the key itself says which environment it is for, and using the wrong one
 * fails with a generic INVALID_API_KEYS. So rather than asking, this probes
 * sandbox and production and reports which accepts the pair.
 *
 * The probe is /institutions/get, which needs no linked account and mutates
 * nothing — it is the cheapest call that still exercises authentication.
 *
 * No secret value is ever printed, including on failure.
 */
import { resolveSecret } from "../extensions/finance-core/dist/credentials.js"

const ENVIRONMENTS = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
}

function loadCredentials() {
  const missing = []
  let clientId, secret
  try {
    clientId = resolveSecret("PLAID_CLIENT_ID")
  } catch {
    missing.push("PLAID_CLIENT_ID")
  }
  try {
    secret = resolveSecret("PLAID_SECRET")
  } catch {
    missing.push("PLAID_SECRET")
  }

  if (missing.length > 0) {
    console.error(`Missing credential(s): ${missing.join(", ")}`)
    console.error("")
    for (const name of missing) {
      console.error(`  ./scripts/set-credential.sh ${name}`)
    }
    process.exit(1)
  }
  return { clientId, secret }
}

async function probe(baseUrl, clientId, secret) {
  const response = await fetch(`${baseUrl}/institutions/get`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      secret,
      count: 1,
      offset: 0,
      country_codes: ["US"],
    }),
  })

  const body = await response.json().catch(() => ({}))
  if (response.ok) {
    return { ok: true, institutions: body.total ?? body.institutions?.length ?? 0 }
  }
  // error_code is Plaid's stable identifier; error_message is the prose form.
  return { ok: false, code: body.error_code ?? `HTTP ${response.status}`, message: body.error_message }
}

const { clientId, secret } = loadCredentials()
console.log("Credentials found in the Keychain. Probing Plaid...\n")

const results = {}
for (const [name, baseUrl] of Object.entries(ENVIRONMENTS)) {
  try {
    results[name] = await probe(baseUrl, clientId, secret)
  } catch (err) {
    results[name] = { ok: false, code: "NETWORK", message: err.message }
  }
  const r = results[name]
  console.log(
    r.ok
      ? `  ${name.padEnd(10)} authenticated  (${r.institutions} institutions reachable)`
      : `  ${name.padEnd(10)} rejected       ${r.code}`
  )
}

const working = Object.entries(results).filter(([, r]) => r.ok).map(([name]) => name)

console.log("")
if (working.length === 0) {
  console.log("Neither environment accepted the credentials.")
  console.log("Check the client_id and secret in the Plaid dashboard, then re-store:")
  console.log("  ./scripts/set-credential.sh PLAID_CLIENT_ID")
  console.log("  ./scripts/set-credential.sh PLAID_SECRET")
  process.exit(1)
}

console.log(`Working environment: ${working.join(", ")}`)
console.log(`Set PLAID_ENV=${working[0]} in the MCP server registration.`)
