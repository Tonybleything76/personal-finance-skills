import type {
  StockTwitsMessage,
  StockTwitsMessageSummary,
  StockTwitsSentimentResult,
  ToolContext,
  ToolResult,
} from "../types.js"
import { stocktwitsRequest } from "../clients/stocktwits.js"

interface StockTwitsSentimentInput {
  readonly symbol: string
  readonly limit?: number
}

interface StockTwitsStreamResponse {
  readonly messages: ReadonlyArray<StockTwitsMessage>
}

/**
 * Reduce a wire message to the fields that bear on sentiment.
 *
 * Follower count is kept because it is the only signal here of how much weight
 * a post carries; everything else dropped is presentation data for the
 * StockTwits app.
 */
function summarize(message: StockTwitsMessage): StockTwitsMessageSummary {
  return {
    id: message.id,
    body: message.body,
    created_at: message.created_at,
    user: message.user?.username ?? "unknown",
    followers: message.user?.followers ?? 0,
    sentiment: message.entities?.sentiment?.basic ?? null,
  }
}

/**
 * Count sentiment tags.
 *
 * Most StockTwits posts carry no tag at all — a stream of twenty typically
 * labels fewer than half. Reporting only { bullish, bearish, total } invited
 * reading the remainder as neutral opinion when it is really absence of data,
 * so labeled and unlabeled are reported separately.
 */
function aggregateSentiment(messages: ReadonlyArray<StockTwitsMessage>) {
  let bullish = 0
  let bearish = 0

  for (const message of messages) {
    const basic = message.entities?.sentiment?.basic
    if (basic === "Bullish") {
      bullish += 1
    } else if (basic === "Bearish") {
      bearish += 1
    }
  }

  const labeled = bullish + bearish
  return {
    bullish,
    bearish,
    labeled,
    unlabeled: messages.length - labeled,
    total: messages.length,
  }
}

export const stocktwitsSentimentTool = {
  name: "social_stocktwits_sentiment",
  description:
    "Get StockTwits message stream and sentiment breakdown for a stock symbol. " +
    "Returns bullish/bearish counts alongside the messages; note that most posts " +
    "carry no sentiment tag, so `labeled` is usually well below `total`.",
  input_schema: {
    type: "object",
    properties: {
      symbol: {
        type: "string",
        description: "Stock ticker symbol (e.g. 'AAPL', 'TSLA').",
      },
      limit: {
        type: "number",
        description:
          "Maximum number of messages to retrieve. Defaults to 20.",
      },
    },
    required: ["symbol"],
    additionalProperties: false,
  },
  async handler(
    input: StockTwitsSentimentInput,
    context: ToolContext
  ): Promise<ToolResult<StockTwitsSentimentResult>> {
    try {
      const symbol = input.symbol.toUpperCase()
      const limit = input.limit ?? 20

      const response = await stocktwitsRequest<StockTwitsStreamResponse>(
        context.config,
        `/streams/symbol/${encodeURIComponent(symbol)}.json?limit=${limit}`
      )

      const messages = response.messages ?? []
      const sentiment = aggregateSentiment(messages)

      return {
        success: true,
        data: {
          symbol,
          sentiment,
          messages: messages.map(summarize),
          timestamp: new Date().toISOString(),
        },
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        error: `Failed to retrieve StockTwits sentiment: ${message}`,
      }
    }
  },
}
