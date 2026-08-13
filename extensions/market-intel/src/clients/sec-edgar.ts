import type { MarketIntelConfig } from "../types.js"

const SEC_EDGAR_DATA_BASE = "https://data.sec.gov"

/**
 * Join a base URL with a path, keeping any path already on the base.
 *
 * `new URL("/search-index", "https://efts.sec.gov/LATEST")` yields
 * "https://efts.sec.gov/search-index" — a leading slash is an absolute path and
 * replaces the base's path entirely, silently dropping "/LATEST". SEC answers
 * the truncated URL with a bare 403, which reads like a User-Agent rejection
 * rather than a wrong path. Concatenate instead, normalising the seam.
 */
function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`
}

export async function secEdgarSearchRequest<T>(
  config: MarketIntelConfig,
  path: string,
  params?: Record<string, string | undefined>
): Promise<T> {
  const url = new URL(joinUrl(config.secEdgarBaseUrl, path))

  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        url.searchParams.set(key, value)
      }
    }
  }

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      "User-Agent": config.secEdgarUserAgent,
      Accept: "application/json",
    },
  })

  if (!response.ok) {
    const errorText = await response.text()
    let errorMessage: string
    try {
      const errorJson = JSON.parse(errorText)
      errorMessage = errorJson.error ?? errorJson.message ?? errorText
    } catch {
      errorMessage = errorText
    }
    throw new Error(
      `SEC EDGAR API error (${response.status}): ${errorMessage}`
    )
  }

  return response.json() as Promise<T>
}

export async function secEdgarDataRequest<T>(
  config: MarketIntelConfig,
  path: string
): Promise<T> {
  const url = new URL(path, SEC_EDGAR_DATA_BASE)

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      "User-Agent": config.secEdgarUserAgent,
      Accept: "application/json",
    },
  })

  if (!response.ok) {
    const errorText = await response.text()
    let errorMessage: string
    try {
      const errorJson = JSON.parse(errorText)
      errorMessage = errorJson.error ?? errorJson.message ?? errorText
    } catch {
      errorMessage = errorText
    }
    throw new Error(
      `SEC EDGAR Data API error (${response.status}): ${errorMessage}`
    )
  }

  return response.json() as Promise<T>
}
