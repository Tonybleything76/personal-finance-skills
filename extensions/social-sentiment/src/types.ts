// ── Social Sentiment Extension Types ──

// ── Config ──

export interface SocialSentimentConfig {
  readonly stocktwitsBaseUrl: string
  readonly xApiBearerToken: string | null
  readonly xApiBaseUrl: string
  readonly quiverApiKey: string | null
  readonly quiverBaseUrl: string
}

// ── Tool Context ──

export interface ToolContext {
  readonly config: SocialSentimentConfig
}

// ── Tool Result Envelope ──

export interface ToolResult<T> {
  readonly success: boolean
  readonly data?: T
  readonly error?: string
}

// ── StockTwits ──

export interface StockTwitsMessage {
  readonly id: number
  readonly body: string
  readonly created_at: string
  readonly user: {
    readonly id: number
    readonly username: string
    readonly followers: number
  }
  readonly entities: {
    readonly sentiment: {
      readonly basic: "Bullish" | "Bearish" | null
    }
  }
  readonly likes: {
    readonly total: number
  }
}

/**
 * A StockTwits message reduced to the fields that bear on sentiment.
 *
 * The wire object carries eleven top-level fields including `tokenized_body`
 * (the body re-parsed into typed tokens), a twenty-field user object, `prices`,
 * `links`, `discussion`, and `mentioned_users`. Twenty messages of that come to
 * roughly 18,000 tokens — more than most whole conversations — to answer a
 * question about whether people are bullish.
 */
export interface StockTwitsMessageSummary {
  readonly id: number
  readonly body: string
  readonly created_at: string
  readonly user: string
  readonly followers: number
  /** "Bullish", "Bearish", or null when the poster tagged neither. */
  readonly sentiment: string | null
}

export interface StockTwitsSentimentResult {
  readonly symbol: string
  readonly sentiment: {
    readonly bullish: number
    readonly bearish: number
    /** Messages carrying a sentiment tag. bullish + bearish. */
    readonly labeled: number
    /** Messages with no sentiment tag — most of a typical stream. */
    readonly unlabeled: number
    /** Messages examined. labeled + unlabeled. */
    readonly total: number
  }
  readonly messages: ReadonlyArray<StockTwitsMessageSummary>
  readonly timestamp: string
}

export interface StockTwitsTrendingSymbol {
  readonly symbol: string
  readonly title: string
  readonly exchange: string
  readonly sector: string | null
  readonly watchlist_count: number
}

// ── X/Twitter ──

export interface XTweet {
  readonly id: string
  readonly text: string
  readonly created_at: string
  readonly author_id: string
  readonly public_metrics: {
    readonly retweet_count: number
    readonly reply_count: number
    readonly like_count: number
    readonly quote_count: number
  }
}

// ── Quiver Quantitative ──

export interface QuiverCongressTrade {
  readonly transaction_date: string
  readonly disclosure_date: string
  readonly representative: string
  readonly party: string
  readonly house: "House" | "Senate"
  readonly ticker: string
  readonly transaction_type: "Purchase" | "Sale" | "Exchange"
  readonly amount: string
  readonly asset_description: string
}
