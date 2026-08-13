import type {
  MarketIntelConfig,
  ToolResult,
  SecFiling,
  SecSubmission,
} from "../types.js"
import { secEdgarSearchRequest, secEdgarDataRequest } from "../clients/sec-edgar.js"

interface SecFilingsInput {
  readonly symbol: string
  readonly formType?: string
  readonly limit?: number
}

interface SecFilingsOutput {
  readonly filings: ReadonlyArray<SecFiling>
  readonly company: string
  readonly cik: string
}

interface CompanySearchResponse {
  readonly hits: {
    readonly hits: ReadonlyArray<{
      /** Accession number plus document, e.g. "0001193125-10-238044:R26.xml". */
      readonly _id: string
      readonly _source: {
        /** Zero-padded CIKs of every filer on the document. */
        readonly ciks?: ReadonlyArray<string>
        /** e.g. "APPLE INC  (AAPL)  (CIK 0000320193)" */
        readonly display_names?: ReadonlyArray<string>
      }
    }>
  }
}

function padCik(cik: string): string {
  return cik.padStart(10, "0")
}

/**
 * Pull the company name out of an EDGAR display name.
 *
 * EDGAR returns "APPLE INC  (AAPL)  (CIK 0000320193)" — the name followed by
 * parenthesised ticker and CIK, each separated by a run of spaces. Splitting on
 * that run rather than on "(" keeps names that legitimately contain brackets
 * intact.
 */
function parseDisplayName(displayName: string): string {
  return displayName.split(/\s{2,}\(/)[0].trim()
}

function parseFilings(
  submission: SecSubmission,
  formType: string | undefined,
  limit: number
): ReadonlyArray<SecFiling> {
  const recent = submission.filings.recent
  const count = recent.accessionNumber.length
  const filings: Array<SecFiling> = []

  for (let i = 0; i < count && filings.length < limit; i++) {
    if (formType && recent.form[i] !== formType) {
      continue
    }
    filings.push({
      accessionNumber: recent.accessionNumber[i],
      filingDate: recent.filingDate[i],
      reportDate: recent.reportDate[i],
      form: recent.form[i],
      primaryDocument: recent.primaryDocument[i],
      primaryDocDescription: recent.primaryDocDescription[i],
      fileNumber: "",
      filmNumber: "",
      items: "",
      size: 0,
      isXBRL: false,
      isInlineXBRL: false,
    })
  }

  return filings
}

export const secFilingsTool = {
  name: "intel_sec_filings",
  description:
    "Get SEC EDGAR filings for a company by ticker symbol. Resolves ticker to CIK and fetches recent submissions.",
  input_schema: {
    type: "object",
    properties: {
      symbol: {
        type: "string",
        description: "Stock ticker symbol (e.g. 'AAPL', 'MSFT').",
      },
      formType: {
        type: "string",
        description:
          "Filter by form type (e.g. '10-K', '10-Q', '8-K'). Returns all types if not specified.",
      },
      limit: {
        type: "number",
        description:
          "Maximum number of filings to return. Defaults to 20.",
      },
    },
    required: ["symbol"],
    additionalProperties: false,
  },
  async handler(
    input: SecFilingsInput,
    context: { config: MarketIntelConfig }
  ): Promise<ToolResult<SecFilingsOutput>> {
    try {
      const limit = input.limit ?? 20

      const searchResult = await secEdgarSearchRequest<CompanySearchResponse>(
        context.config,
        "/search-index",
        { q: `"${input.symbol}"`, forms: "10-K" }
      )

      if (
        !searchResult.hits ||
        !searchResult.hits.hits ||
        searchResult.hits.hits.length === 0
      ) {
        return {
          success: false,
          error: `No SEC filings found for symbol: ${input.symbol}`,
        }
      }

      // The CIK comes from _source.ciks, not from _id. _id is the accession
      // number plus a document name ("0001193125-10-238044:R26.xml"); reading
      // it as a CIK built a submissions URL that SEC answered with a 404.
      const top = searchResult.hits.hits[0]
      const rawCik = top._source.ciks?.[0]
      if (!rawCik) {
        return {
          success: false,
          error: `SEC returned a filing for ${input.symbol} with no CIK attached, so its submissions cannot be fetched.`,
        }
      }

      const paddedCik = padCik(rawCik)
      // Callers expect the unpadded form, which is what EDGAR's own URLs use.
      const cik = rawCik.replace(/^0+/, "")
      const companyName = top._source.display_names?.[0]
        ? parseDisplayName(top._source.display_names[0])
        : input.symbol

      const submission = await secEdgarDataRequest<SecSubmission>(
        context.config,
        `/submissions/CIK${paddedCik}.json`
      )

      const filings = parseFilings(submission, input.formType, limit)

      return {
        success: true,
        data: {
          filings,
          company: companyName,
          cik,
        },
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        error: `Failed to fetch SEC filings: ${message}`,
      }
    }
  },
}
