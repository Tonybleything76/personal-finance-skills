import type { FinanceStore } from "../storage/store.js"
import type {
  Account,
  AccountType,
  DataFreshness,
  GetNetWorthInput,
  NetWorthBreakdown,
  NetWorthAccountEntry,
  NetWorthCategory,
  PendingActivity,
} from "../types.js"

/**
 * Pending charges are few by nature — they settle within days. This ceiling is
 * high enough to never truncate in practice, and exists so an unbounded query
 * can't be issued by accident.
 */
const PENDING_QUERY_LIMIT = 10_000

export const getNetWorthTool = {
  name: "finance_get_net_worth",
  description:
    "Calculate total net worth from all connected accounts. Returns a breakdown by account type and individual account, showing total assets, total liabilities, and net worth.",
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    properties: {
      userId: { type: "string", description: "User identifier" },
      asOf: {
        type: "string",
        description: "Optional ISO timestamp for point-in-time calculation",
      },
    },
    required: ["userId"],
  },

  createHandler(store: FinanceStore) {
    return async (input: GetNetWorthInput): Promise<NetWorthBreakdown> => {
      const accounts = store.getAccounts()
      const positions = store.getPositions()
      const liabilities = store.getLiabilities()

      const liabilityTypes: ReadonlyArray<AccountType> = ["credit", "loan", "mortgage"]

      const accountEntries: ReadonlyArray<NetWorthAccountEntry> = accounts.map((acct) => {
        const isLiability = liabilityTypes.includes(acct.type)
        const positionsValue = positions
          .filter((p) => p.accountId === acct.id)
          .reduce((sum, p) => sum + p.marketValue, 0)

        const balance =
          acct.type === "investment" || acct.type === "brokerage" || acct.type === "retirement"
            ? positionsValue > 0
              ? positionsValue
              : acct.balances.current
            : acct.balances.current

        return {
          accountId: acct.id,
          accountName: acct.name,
          institutionName: acct.institutionName,
          type: acct.type,
          balance: roundCents(balance),
          isLiability,
        }
      })

      const liabilityEntries: ReadonlyArray<NetWorthAccountEntry> = liabilities
        .filter((l) => !accountEntries.some((ae) => ae.accountId === l.accountId))
        .map((l) => ({
          accountId: l.accountId,
          accountName: `${l.type} liability`,
          institutionName: "Unknown",
          type: "loan" as AccountType,
          balance: roundCents(-l.currentBalance),
          isLiability: true,
        }))

      const allEntries = [...accountEntries, ...liabilityEntries]

      const totalAssets = roundCents(
        allEntries.filter((e) => !e.isLiability).reduce((sum, e) => sum + e.balance, 0)
      )
      const totalLiabilities = roundCents(
        Math.abs(
          allEntries.filter((e) => e.isLiability).reduce((sum, e) => sum + e.balance, 0)
        )
      )

      const categoryMap = new Map<AccountType, { totalValue: number; accountCount: number }>()
      for (const entry of allEntries) {
        const existing = categoryMap.get(entry.type) ?? { totalValue: 0, accountCount: 0 }
        categoryMap.set(entry.type, {
          totalValue: existing.totalValue + entry.balance,
          accountCount: existing.accountCount + 1,
        })
      }

      const byCategory: ReadonlyArray<NetWorthCategory> = Array.from(categoryMap.entries())
        .map(([category, data]) => ({
          category,
          totalValue: roundCents(data.totalValue),
          accountCount: data.accountCount,
        }))
        .sort((a, b) => Math.abs(b.totalValue) - Math.abs(a.totalValue))

      const netWorth = roundCents(totalAssets - totalLiabilities)

      return {
        totalAssets,
        totalLiabilities,
        netWorth,
        currency: "USD",
        asOf: input.asOf ?? new Date().toISOString(),
        byCategory,
        byAccount: allEntries,
        pending: computePending(store, input.userId, netWorth),
        freshness: computeFreshness(accounts, input.asOf),
      }
    }
  },
}

/**
 * Pending charges are reported alongside the settled figure rather than folded
 * into it. Blending them produces one number that answers neither "what has
 * actually cleared" nor "what is already spoken for".
 */
function computePending(
  store: FinanceStore,
  userId: string,
  netWorth: number
): PendingActivity {
  const { transactions } = store.getTransactions({
    userId,
    status: "pending",
    limit: PENDING_QUERY_LIMIT,
  })

  // Providers use positive amounts for money LEAVING the account, so a pending
  // charge of +200 should reduce net worth by 200. Negating turns the raw
  // outflow total into an adjustment that can simply be added.
  const adjustment = roundCents(-transactions.reduce((sum, tx) => sum + tx.amount, 0))

  return {
    adjustment,
    count: transactions.length,
    projectedNetWorth: roundCents(netWorth + adjustment),
  }
}

/**
 * Reports the OLDEST sync across accounts, not the newest. A net worth figure
 * is only as current as its stalest input — averaging or taking the most recent
 * would overstate how fresh the total really is.
 */
function computeFreshness(
  accounts: ReadonlyArray<Account>,
  asOf: string | undefined
): DataFreshness {
  const synced = accounts.filter((acct) => Boolean(acct.lastSyncedAt))

  const stalest = synced.reduce<Account | null>(
    (oldest, acct) =>
      oldest === null || acct.lastSyncedAt < oldest.lastSyncedAt ? acct : oldest,
    null
  )

  const parsedAsOf = asOf ? Date.parse(asOf) : Number.NaN
  const referenceTime = Number.isNaN(parsedAsOf) ? Date.now() : parsedAsOf
  const parsedSync = stalest ? Date.parse(stalest.lastSyncedAt) : Number.NaN

  return {
    oldestSyncAt: stalest?.lastSyncedAt ?? null,
    stalestAccountName: stalest?.name ?? null,
    minutesSinceOldestSync: Number.isNaN(parsedSync)
      ? null
      : Math.max(0, Math.round((referenceTime - parsedSync) / 60_000)),
    accountsNeverSynced: accounts.length - synced.length,
  }
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100
}
