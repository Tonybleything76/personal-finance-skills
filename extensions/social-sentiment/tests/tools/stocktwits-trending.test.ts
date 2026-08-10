import { describe, it, expect, vi, beforeEach } from "vitest"
import { stocktwitsTrendingTool } from "../../src/tools/stocktwits-trending.ts"
import {
  mockContext,
  mockFetchSuccess,
  mockFetchError,
  getLastFetchCall,
} from "../helpers.ts"

describe("stocktwitsTrendingTool", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  // Field names and extras copied from a live StockTwits response. The old
  // fixture listed only the three fields the declared type names, which made
  // a pass-through look like a projection — a TypeScript interface narrows
  // nothing at runtime, so all thirty wire fields reached the caller.
  const wireSymbol = (symbol: string, title: string, watchlist_count: number) => ({
    id: 686,
    symbol,
    symbol_mic: `${symbol}.XNAS`,
    symbol_display: symbol,
    exchange: "NASDAQ",
    region: "US",
    logo_url: `https://logos.stocktwits-cdn.com/${symbol}.png`,
    title,
    aliases: [],
    deeplink: `symbol/${symbol}`,
    watchlist_count,
    sector: "Technology",
    industry: "Consumer Electronics",
    cusip: "037833100",
    isin: "US0378331005",
    should_seo_index: true,
    earnings_cta: "up_earn_tab",
  })

  const mockSymbols = [
    wireSymbol("AAPL", "Apple Inc.", 250000),
    wireSymbol("TSLA", "Tesla, Inc.", 300000),
    wireSymbol("NVDA", "NVIDIA Corporation", 180000),
  ]

  it("returns trending symbols on success", async () => {
    mockFetchSuccess({ symbols: mockSymbols })

    const result = await stocktwitsTrendingTool.handler({}, mockContext)

    expect(result.success).toBe(true)
    expect(result.data?.symbols).toEqual([
      { symbol: "AAPL", title: "Apple Inc.", exchange: "NASDAQ", sector: "Technology", watchlist_count: 250000 },
      { symbol: "TSLA", title: "Tesla, Inc.", exchange: "NASDAQ", sector: "Technology", watchlist_count: 300000 },
      { symbol: "NVDA", title: "NVIDIA Corporation", exchange: "NASDAQ", sector: "Technology", watchlist_count: 180000 },
    ])
  })

  it("drops the wire fields the declared type does not name", async () => {
    mockFetchSuccess({ symbols: mockSymbols })

    const result = await stocktwitsTrendingTool.handler({}, mockContext)

    const serialized = JSON.stringify(result.data?.symbols)
    for (const dropped of ["logo_url", "cusip", "isin", "deeplink", "earnings_cta", "should_seo_index"]) {
      expect(serialized, dropped).not.toContain(dropped)
    }
  })

  it("returns error on API failure", async () => {
    mockFetchError(503, "Service unavailable")

    const result = await stocktwitsTrendingTool.handler({}, mockContext)

    expect(result.success).toBe(false)
    expect(result.error).toContain("Failed to retrieve StockTwits trending symbols")
    expect(result.error).toContain("503")
  })

  it("calls the correct StockTwits trending URL", async () => {
    mockFetchSuccess({ symbols: [] })

    await stocktwitsTrendingTool.handler({}, mockContext)

    const { url } = getLastFetchCall()
    expect(url).toContain("https://api.stocktwits.com/api/2")
    expect(url).toContain("/trending/symbols.json")
  })

  it("passes custom limit parameter", async () => {
    mockFetchSuccess({ symbols: [] })

    await stocktwitsTrendingTool.handler({ limit: 10 }, mockContext)

    const { url } = getLastFetchCall()
    expect(url).toContain("limit=10")
  })

  it("defaults limit to 20 when not provided", async () => {
    mockFetchSuccess({ symbols: [] })

    await stocktwitsTrendingTool.handler({}, mockContext)

    const { url } = getLastFetchCall()
    expect(url).toContain("limit=20")
  })

  it("handles empty symbols array gracefully", async () => {
    mockFetchSuccess({ symbols: [] })

    const result = await stocktwitsTrendingTool.handler({}, mockContext)

    expect(result.success).toBe(true)
    expect(result.data?.symbols).toEqual([])
  })
})
