import { describe, it, expect, vi, beforeEach } from "vitest"
import { secSearchTool } from "../../src/tools/sec-search.ts"
import {
  mockContext,
  mockFetchSuccess,
  mockFetchError,
  getLastFetchCall,
} from "../helpers.ts"

describe("intel_sec_search", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  // Field names copied from a live EDGAR response. The previous fixture used
  // `entity_name` and `display_date_filed`, which EDGAR never sends.
  const hit = (fileType: string, fileDate: string) => ({
    _id: `0000320193-24-000123:doc-${fileType}.htm`,
    _source: {
      file_date: fileDate,
      display_names: ["APPLE INC  (AAPL)  (CIK 0000320193)"],
      ciks: ["0000320193"],
      adsh: "0000320193-24-000123",
      file_num: "001-36743",
      file_type: fileType,
      file_description: "Annual Report",
      form: fileType,
      root_forms: [fileType],
    },
  })

  const mockSearchResult = {
    hits: {
      total: { value: 42 },
      hits: [hit("10-K", "2024-11-01"), hit("10-Q", "2024-08-01")],
    },
  }

  it("returns search results on success", async () => {
    mockFetchSuccess(mockSearchResult)

    const result = await secSearchTool.handler(
      { query: "artificial intelligence" },
      mockContext
    )

    expect(result.success).toBe(true)
    expect(result.data?.hits.total.value).toBe(42)
    expect(result.data?.hits.hits).toHaveLength(2)
  })

  it("returns error on API failure", async () => {
    mockFetchError(400, "Bad Request")

    const result = await secSearchTool.handler(
      { query: "test" },
      mockContext
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain("Failed to search SEC filings")
    expect(result.error).toContain("400")
  })

  it("constructs correct URL with query param", async () => {
    mockFetchSuccess(mockSearchResult)

    await secSearchTool.handler(
      { query: "revenue growth" },
      mockContext
    )

    const { url } = getLastFetchCall()
    // Asserts the full path, not just "search-index". The looser form matched
    // https://efts.sec.gov/search-index too — the /LATEST-less URL that SEC
    // answers with a 403 — which is how that bug went unnoticed.
    expect(url).toContain("https://efts.sec.gov/LATEST/search-index")
    expect(url).toContain("q=revenue+growth")
  })

  it("includes forms filter when provided", async () => {
    mockFetchSuccess(mockSearchResult)

    await secSearchTool.handler(
      { query: "earnings", forms: "10-K,10-Q" },
      mockContext
    )

    const { url } = getLastFetchCall()
    expect(url).toContain("forms=10-K%2C10-Q")
  })

  it("includes date range when dateFrom and dateTo are provided", async () => {
    mockFetchSuccess(mockSearchResult)

    await secSearchTool.handler(
      { query: "earnings", dateFrom: "2024-01-01", dateTo: "2024-12-31" },
      mockContext
    )

    const { url } = getLastFetchCall()
    expect(url).toContain("dateRange=")
    expect(url).toContain("2024-01-01")
    expect(url).toContain("2024-12-31")
  })

  it("defaults limit to 20", async () => {
    mockFetchSuccess(mockSearchResult)

    await secSearchTool.handler(
      { query: "test" },
      mockContext
    )

    const { url } = getLastFetchCall()
    expect(url).toContain("size=20")
  })

  it("uses custom limit", async () => {
    mockFetchSuccess(mockSearchResult)

    await secSearchTool.handler(
      { query: "test", limit: 5 },
      mockContext
    )

    const { url } = getLastFetchCall()
    expect(url).toContain("size=5")
  })

  it("sends User-Agent header", async () => {
    mockFetchSuccess(mockSearchResult)

    await secSearchTool.handler(
      { query: "test" },
      mockContext
    )

    const { options } = getLastFetchCall()
    const headers = options.headers as Record<string, string>
    expect(headers["User-Agent"]).toBe("TestAgent/1.0 (test@example.com)")
  })

  describe("limit enforcement", () => {
    // EDGAR ignores `size` and returns 100 hits regardless, so the tool has to
    // truncate. Without this the `limit` parameter does nothing and every call
    // returns a hundred filings.
    const hundredHits = {
      hits: {
        total: { value: 10000 },
        hits: Array.from({ length: 100 }, (_, i) =>
          hit("10-K", `2024-01-${String((i % 28) + 1).padStart(2, "0")}`)
        ),
      },
    }

    it("truncates to the requested limit when EDGAR ignores size", async () => {
      mockFetchSuccess(hundredHits)

      const result = await secSearchTool.handler({ query: "ai", limit: 3 }, mockContext)

      expect(result.success).toBe(true)
      expect(result.data?.hits.hits).toHaveLength(3)
    })

    it("truncates to 20 by default", async () => {
      mockFetchSuccess(hundredHits)

      const result = await secSearchTool.handler({ query: "ai" }, mockContext)

      expect(result.data?.hits.hits).toHaveLength(20)
    })

    it("reports EDGAR's true total, not the truncated count", async () => {
      mockFetchSuccess(hundredHits)

      const result = await secSearchTool.handler({ query: "ai", limit: 3 }, mockContext)

      expect(result.data?.hits.total.value).toBe(10000)
    })

    it("leaves a short result set alone", async () => {
      mockFetchSuccess(mockSearchResult)

      const result = await secSearchTool.handler({ query: "ai", limit: 50 }, mockContext)

      expect(result.data?.hits.hits).toHaveLength(2)
    })
  })
})
