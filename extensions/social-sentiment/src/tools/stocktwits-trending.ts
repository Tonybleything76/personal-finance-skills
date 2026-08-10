import type { StockTwitsTrendingSymbol, ToolContext, ToolResult } from "../types.js"
import { stocktwitsRequest } from "../clients/stocktwits.js"

interface StockTwitsTrendingInput {
  readonly limit?: number
}

/**
 * The wire shape, which is far wider than StockTwitsTrendingSymbol.
 *
 * The declared type named three fields, but the tool passed the raw response
 * through — and a TypeScript interface narrows nothing at runtime, so all
 * thirty fields (logo URLs, CUSIP, ISIN, SEO flags, earnings CTA copy) reached
 * the caller anyway. Projecting explicitly is what actually makes the declared
 * shape true.
 */
interface StockTwitsTrendingWireSymbol {
  readonly symbol: string
  readonly title: string
  readonly exchange?: string
  readonly sector?: string | null
  readonly watchlist_count: number
}

interface StockTwitsTrendingResponse {
  readonly symbols: ReadonlyArray<StockTwitsTrendingWireSymbol>
}

function summarize(symbol: StockTwitsTrendingWireSymbol): StockTwitsTrendingSymbol {
  return {
    symbol: symbol.symbol,
    title: symbol.title,
    exchange: symbol.exchange ?? "",
    sector: symbol.sector ?? null,
    watchlist_count: symbol.watchlist_count,
  }
}

export const stocktwitsTrendingTool = {
  name: "social_stocktwits_trending",
  description:
    "Get trending stock symbols on StockTwits with watchlist counts",
  input_schema: {
    type: "object",
    properties: {
      limit: {
        type: "number",
        description:
          "Maximum number of trending symbols to return. Defaults to 20.",
      },
    },
    additionalProperties: false,
  },
  async handler(
    input: StockTwitsTrendingInput,
    context: ToolContext
  ): Promise<ToolResult<{ readonly symbols: ReadonlyArray<StockTwitsTrendingSymbol> }>> {
    try {
      const limit = input.limit ?? 20

      const response = await stocktwitsRequest<StockTwitsTrendingResponse>(
        context.config,
        `/trending/symbols.json?limit=${limit}`
      )

      const symbols = (response.symbols ?? []).map(summarize)

      return {
        success: true,
        data: { symbols },
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        error: `Failed to retrieve StockTwits trending symbols: ${message}`,
      }
    }
  },
}
