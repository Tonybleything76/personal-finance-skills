import { describe, it, expect, vi, beforeEach } from "vitest"
import { secFilingsTool } from "../../src/tools/sec-filings.ts"
import {
  mockContext,
  mockFetchError,
  mockFetchSequence,
  getFetchCall,
} from "../helpers.ts"

describe("intel_sec_filings", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  // Copied from a live EDGAR response. The previous fixture invented
  // `_id: "320193"` and `entity_name`, which made a broken CIK lookup look
  // correct in tests while 404ing against the real API. A fixture that does
  // not match the wire format tests nothing.
  const mockSearchResult = {
    hits: {
      hits: [
        {
          _id: "0001193125-10-238044:R26.xml",
          _source: {
            ciks: ["0000320193"],
            display_names: ["APPLE INC  (AAPL)  (CIK 0000320193)"],
            adsh: "0001193125-10-238044",
            file_type: "10-K",
            file_date: "2024-11-01",
          },
        },
      ],
    },
  }

  const mockSubmission = {
    cik: "320193",
    entityType: "operating",
    sic: "3571",
    sicDescription: "Electronic Computers",
    name: "Apple Inc.",
    tickers: ["AAPL"],
    exchanges: ["Nasdaq"],
    filings: {
      recent: {
        accessionNumber: [
          "0000320193-24-000123",
          "0000320193-24-000100",
          "0000320193-23-000090",
        ],
        filingDate: ["2024-11-01", "2024-08-01", "2024-02-01"],
        reportDate: ["2024-09-30", "2024-06-30", "2023-12-31"],
        form: ["10-K", "10-Q", "10-Q"],
        primaryDocument: ["aapl-20240930.htm", "aapl-20240630.htm", "aapl-20231231.htm"],
        primaryDocDescription: [
          "10-K Annual Report",
          "10-Q Quarterly Report",
          "10-Q Quarterly Report",
        ],
      },
    },
  }

  it("returns SEC filings on success", async () => {
    mockFetchSequence([
      { body: mockSearchResult },
      { body: mockSubmission },
    ])

    const result = await secFilingsTool.handler(
      { symbol: "AAPL" },
      mockContext
    )

    expect(result.success).toBe(true)
    expect(result.data?.filings).toHaveLength(3)
    // EDGAR reports names uppercased, with the ticker and CIK appended.
    expect(result.data?.company).toBe("APPLE INC")
    expect(result.data?.cik).toBe("320193")
  })

  it("returns error when no filings found for symbol", async () => {
    mockFetchSequence([
      { body: { hits: { hits: [] } } },
    ])

    const result = await secFilingsTool.handler(
      { symbol: "XYZFAKE" },
      mockContext
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain("No SEC filings found for symbol: XYZFAKE")
  })

  it("returns error on API failure", async () => {
    mockFetchError(503, "Service Unavailable")

    const result = await secFilingsTool.handler(
      { symbol: "AAPL" },
      mockContext
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain("Failed to fetch SEC filings")
    expect(result.error).toContain("503")
  })

  it("filters by formType when provided", async () => {
    mockFetchSequence([
      { body: mockSearchResult },
      { body: mockSubmission },
    ])

    const result = await secFilingsTool.handler(
      { symbol: "AAPL", formType: "10-K" },
      mockContext
    )

    expect(result.success).toBe(true)
    expect(result.data?.filings).toHaveLength(1)
    expect(result.data?.filings[0].form).toBe("10-K")
  })

  it("limits the number of filings returned", async () => {
    mockFetchSequence([
      { body: mockSearchResult },
      { body: mockSubmission },
    ])

    const result = await secFilingsTool.handler(
      { symbol: "AAPL", limit: 2 },
      mockContext
    )

    expect(result.success).toBe(true)
    expect(result.data?.filings).toHaveLength(2)
  })

  it("constructs search URL with correct params", async () => {
    mockFetchSequence([
      { body: mockSearchResult },
      { body: mockSubmission },
    ])

    await secFilingsTool.handler({ symbol: "AAPL" }, mockContext)

    const searchCall = getFetchCall(0)
    expect(searchCall.url).toContain("https://efts.sec.gov/LATEST/search-index")
    expect(searchCall.url).toContain("q=%22AAPL%22")
  })

  it("pads CIK to 10 digits for data request", async () => {
    mockFetchSequence([
      { body: mockSearchResult },
      { body: mockSubmission },
    ])

    await secFilingsTool.handler({ symbol: "AAPL" }, mockContext)

    const dataCall = getFetchCall(1)
    expect(dataCall.url).toContain("CIK0000320193.json")
  })

  it("sends User-Agent header in requests", async () => {
    mockFetchSequence([
      { body: mockSearchResult },
      { body: mockSubmission },
    ])

    await secFilingsTool.handler({ symbol: "AAPL" }, mockContext)

    const searchCall = getFetchCall(0)
    const headers = searchCall.options.headers as Record<string, string>
    expect(headers["User-Agent"]).toBe("TestAgent/1.0 (test@example.com)")
  })

  describe("CIK resolution", () => {
    // These guard the bug that made this tool 404 against the live API: the
    // CIK was read from _id, which is an accession number plus a document
    // name, not a CIK.
    it("takes the CIK from _source.ciks, never from _id", async () => {
      mockFetchSequence([{ body: mockSearchResult }, { body: mockSubmission }])

      await secFilingsTool.handler({ symbol: "AAPL" }, mockContext)

      const dataCall = getFetchCall(1)
      expect(dataCall.url).toContain("CIK0000320193.json")
      // _id is "0001193125-10-238044:R26.xml" — no part of it may reach the URL.
      expect(dataCall.url).not.toContain("1193125")
      expect(dataCall.url).not.toContain(".xml")
    })

    it("fails clearly when EDGAR returns a hit with no CIK", async () => {
      mockFetchSequence([
        { body: { hits: { hits: [{ _id: "x", _source: { display_names: ["ACME"] } }] } } },
      ])

      const result = await secFilingsTool.handler({ symbol: "ACME" }, mockContext)

      expect(result.success).toBe(false)
      expect(result.error).toContain("no CIK")
    })

    it("strips the ticker and CIK suffix from the display name", async () => {
      mockFetchSequence([{ body: mockSearchResult }, { body: mockSubmission }])

      const result = await secFilingsTool.handler({ symbol: "AAPL" }, mockContext)

      expect(result.data?.company).toBe("APPLE INC")
    })

    it("falls back to the symbol when EDGAR sends no display name", async () => {
      mockFetchSequence([
        { body: { hits: { hits: [{ _id: "x", _source: { ciks: ["0000320193"] } }] } } },
        { body: mockSubmission },
      ])

      const result = await secFilingsTool.handler({ symbol: "AAPL" }, mockContext)

      expect(result.success).toBe(true)
      expect(result.data?.company).toBe("AAPL")
    })
  })
})
