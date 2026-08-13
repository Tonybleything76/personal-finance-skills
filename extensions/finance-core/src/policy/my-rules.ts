/**
 * TONY'S POLICY RULES
 *
 * These decide which financial actions this system may take on its own and which
 * ones stop and ask. They live in code, not in the data store, on purpose: a bad
 * write or a wiped data directory cannot silently erase your safety rules.
 *
 * Set by Tony on 2026-08-09:
 *   1. $50 threshold on trades
 *   2. Sells gated harder than buys
 *   3. Transfers hard-blocked
 *   4. Fail-closed — an action with no matching rule is denied
 *
 * ---------------------------------------------------------------------------
 * HOW TO READ A RULE
 *
 *   name              a label, so you know which rule fired
 *   actionType        "trade" | "transfer" | "tax_move" | "rebalance" | "notification"
 *   conditions        when it applies (ALL must be true)
 *   requiredApproval  "none" -> proceed | "user" -> ask you | "advisor" -> hard block
 *
 * A condition reads left to right:
 *   { field: "notional", operator: "gt", value: 50 }
 *        ^ the number       ^ is greater  ^ than this
 *
 * Operators: gt (>), lt (<), gte (>=), lte (<=), eq (=), neq (not =),
 *            in (is one of), not_in (is not one of).
 * ---------------------------------------------------------------------------
 */

import type { PolicyRule } from "../types.js"

export const MY_POLICY_RULES: ReadonlyArray<PolicyRule> = [
  // ── 1. BUYS — anything over $50 asks first ────────────────────────────────
  // A buy under $50 proceeds without interrupting you. Above that, you decide.
  {
    id: "trade-buy-over-50",
    name: "Buy over $50 requires my approval",
    actionType: "trade",
    conditions: [
      { field: "side", operator: "eq", value: "buy" },
      { field: "notional", operator: "gt", value: 50 },
    ],
    requiredApproval: "user",
    isActive: true,
  },

  // ── 1b. BUYS at or under $50 — the only thing that proceeds on its own ────
  // Fail-closed denies anything no rule matches, so without this explicit
  // "yes" your $50 threshold would never let anything through — every trade
  // would ask, and the number would be decorative. This is the one rule in the
  // file that grants permission rather than withholding it.
  //
  // If you would rather ALL trades ask regardless of size, delete this rule.
  {
    id: "trade-buy-under-50",
    name: "Buy of $50 or less proceeds automatically",
    actionType: "trade",
    conditions: [
      { field: "side", operator: "eq", value: "buy" },
      { field: "notional", operator: "lte", value: 50 },
    ],
    requiredApproval: "none",
    isActive: true,
  },

  // ── 2. SELLS — every single one asks, at any size ─────────────────────────
  // This is what "sells harder" means here: no dollar floor at all. A $5 sell
  // still stops and asks. Sells realize capital gains and can trip wash-sale
  // rules, so the consequence isn't proportional to the trade size.
  {
    id: "trade-sell-any-amount",
    name: "Every sell requires my approval, regardless of amount",
    actionType: "trade",
    conditions: [{ field: "side", operator: "eq", value: "sell" }],
    requiredApproval: "user",
    isActive: true,
  },

  // ── 3. TRANSFERS — hard block, no exceptions ──────────────────────────────
  // "advisor" is a hard block: it cannot be approved from inside a session.
  // Moving money is the least reversible thing this system can do, so it is
  // deliberately not something you can wave through on a phone screen.
  //
  // NOTE: this blocks ALL transfers, including between two of your own accounts.
  // The tool's input has no field marking a destination as internal vs external,
  // so there is no safe way to distinguish them. If you later want your own
  // account-to-account moves allowed, tell me and we'll add that field first.
  {
    id: "transfer-hard-block-all",
    name: "All transfers are hard-blocked",
    actionType: "transfer",
    conditions: [{ field: "amount", operator: "gte", value: 0 }],
    requiredApproval: "advisor",
    isActive: true,
  },
]

/**
 * FAIL-CLOSED.
 *
 * When no rule matches an action, deny it and ask rather than allowing it.
 * Silence means no.
 *
 * This covers the action types with no rules above — tax_move, rebalance,
 * notification — and anything added later. Each will stop until you decide
 * what it should do. That is the intended cost of fail-closed.
 */
export const ALLOW_UNMATCHED_ACTIONS = false
