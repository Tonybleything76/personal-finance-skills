import type { FinanceStore } from "../storage/store.js"
import type {
  ApprovalLevel,
  PolicyCheckInput,
  PolicyCheckResult,
  PolicyCondition,
  PolicyRule,
} from "../types.js"
import { MY_POLICY_RULES, ALLOW_UNMATCHED_ACTIONS } from "../policy/my-rules.js"

export const policyCheckTool = {
  name: "finance_policy_check",
  description:
    "Validate a proposed action against user-defined policy rules. Checks trades, transfers, tax moves, and notifications against configured limits, restrictions, and approval requirements. Returns whether the action is allowed and what approvals are needed.",
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    properties: {
      userId: { type: "string", description: "User identifier" },
      actionType: {
        type: "string",
        enum: ["trade", "transfer", "tax_move", "notification", "rebalance"],
        description: "Type of proposed action",
      },
      candidateAction: {
        type: "object",
        description:
          "The proposed action details — structure varies by actionType. For trades: symbol, side, qty, notional. For transfers: fromAccount, toAccount, amount. For tax_move: type, amount, account.",
      },
    },
    required: ["userId", "actionType", "candidateAction"],
  },

  /**
   * @param baselineRules Rules that come from code rather than storage, so a
   *   corrupted or deleted data directory cannot silently remove the safety
   *   rules. Defaults to the owner's rules; injectable so the engine itself can
   *   be tested independently of any particular person's configuration.
   * @param allowUnmatched What happens when no rule matches. Defaults to the
   *   configured policy (fail-closed).
   */
  createHandler(
    store: FinanceStore,
    baselineRules: ReadonlyArray<PolicyRule> = MY_POLICY_RULES,
    allowUnmatched: boolean = ALLOW_UNMATCHED_ACTIONS
  ) {
    return async (input: PolicyCheckInput): Promise<PolicyCheckResult> => {
      // Store rules layer on top of the code baseline.
      const rules = [...baselineRules, ...store.getPolicyRules()]
      const applicableRules = rules.filter(
        (rule) => rule.isActive && rule.actionType === input.actionType
      )

      const matchedRules: string[] = []
      const reasonCodes: string[] = []
      const requiredApprovals = new Set<ApprovalLevel>()

      for (const rule of applicableRules) {
        if (evaluateRule(rule, input.candidateAction)) {
          matchedRules.push(rule.id)
          reasonCodes.push(`rule:${rule.name}`)
          requiredApprovals.add(rule.requiredApproval)
        }
      }

      // No rule spoke to this action. The default decides — and under
      // fail-closed, silence means no. This covers both "no rules exist for
      // this action type" and "rules exist but none matched", which were two
      // separate ways an action could previously slip through as allowed.
      if (matchedRules.length === 0) {
        return allowUnmatched
          ? {
              allowed: true,
              reasonCodes: ["no_matching_rule", "allowed_by_default"],
              matchedRules: [],
              requiredApprovals: ["none"],
            }
          : {
              allowed: false,
              reasonCodes: ["no_matching_rule", "denied_by_default"],
              matchedRules: [],
              requiredApprovals: ["user"],
            }
      }

      // The most restrictive matched rule wins. Previously a permissive rule
      // matching alongside a restrictive one flipped the result to allowed.
      const strictest = strictestApproval(requiredApprovals)
      if (strictest === "advisor") {
        reasonCodes.push("requires_advisor_approval")
      }

      return {
        allowed: strictest === "none",
        reasonCodes,
        matchedRules,
        requiredApprovals: Array.from(requiredApprovals).sort(
          (a, b) => APPROVAL_RANK[b] - APPROVAL_RANK[a]
        ),
      }
    }
  },
}

/** Ordered least to most restrictive. Used to pick the winning approval level. */
const APPROVAL_RANK: Record<ApprovalLevel, number> = {
  none: 0,
  user: 1,
  advisor: 2,
}

function strictestApproval(levels: ReadonlySet<ApprovalLevel>): ApprovalLevel {
  let strictest: ApprovalLevel = "none"
  for (const level of levels) {
    if (APPROVAL_RANK[level] > APPROVAL_RANK[strictest]) {
      strictest = level
    }
  }
  return strictest
}

function evaluateRule(
  rule: PolicyRule,
  candidateAction: Record<string, unknown>
): boolean {
  return rule.conditions.every((condition) =>
    evaluateCondition(condition, candidateAction)
  )
}

function evaluateCondition(
  condition: PolicyCondition,
  action: Record<string, unknown>
): boolean {
  const fieldValue = getNestedValue(action, condition.field)
  if (fieldValue === undefined) return false

  switch (condition.operator) {
    case "gt":
      return typeof fieldValue === "number" && fieldValue > (condition.value as number)
    case "lt":
      return typeof fieldValue === "number" && fieldValue < (condition.value as number)
    case "gte":
      return typeof fieldValue === "number" && fieldValue >= (condition.value as number)
    case "lte":
      return typeof fieldValue === "number" && fieldValue <= (condition.value as number)
    case "eq":
      return fieldValue === condition.value
    case "neq":
      return fieldValue !== condition.value
    case "in":
      return Array.isArray(condition.value) && condition.value.includes(fieldValue)
    case "not_in":
      return Array.isArray(condition.value) && !condition.value.includes(fieldValue)
    default:
      return false
  }
}

function getNestedValue(
  obj: Record<string, unknown>,
  path: string
): unknown {
  const parts = path.split(".")
  let current: unknown = obj
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined
    }
    current = (current as Record<string, unknown>)[part]
  }
  return current
}
