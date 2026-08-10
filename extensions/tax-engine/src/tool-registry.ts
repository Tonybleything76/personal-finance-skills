/**
 * The tax-engine tool registry.
 *
 * Kept separate from the MCP server so the catalogue can be inspected and
 * tested without spawning a transport. mcp-server.ts is then only wiring.
 *
 * Every handler here is a pure function: no network, no credentials, no clock.
 * Given the same input a tool returns the same output, which is the property
 * that makes tax arithmetic auditable.
 */

import { parse1099B } from "./tools/parse-1099b.js"
import { parse1099DIV } from "./tools/parse-1099div.js"
import { parse1099INT } from "./tools/parse-1099int.js"
import { parseW2 } from "./tools/parse-w2.js"
import { parseK1 } from "./tools/parse-k1.js"
import { parse1040 } from "./tools/parse-1040.js"
import { parseScheduleA } from "./tools/parse-schedule-a.js"
import { parseScheduleB } from "./tools/parse-schedule-b.js"
import { parseScheduleC } from "./tools/parse-schedule-c.js"
import { parseScheduleD } from "./tools/parse-schedule-d.js"
import { parseScheduleE } from "./tools/parse-schedule-e.js"
import { parseScheduleSE } from "./tools/parse-schedule-se.js"
import { parseForm8949 } from "./tools/parse-form-8949.js"
import { parseStateReturn } from "./tools/parse-state-return.js"
import { parseForm6251 } from "./tools/parse-form-6251.js"
import { estimateLiability } from "./tools/estimate-liability.js"
import { findTlhCandidates } from "./tools/find-tlh-candidates.js"
import { checkWashSalesHandler } from "./tools/check-wash-sales.js"
import { lotSelection } from "./tools/lot-selection.js"
import { quarterlyEstimate } from "./tools/quarterly-estimate.js"
import { computeScheduleD } from "./calculators/schedule-d-computation.js"
import { computeStateTax } from "./calculators/state-tax-brackets.js"
import { computeAmt } from "./calculators/amt-calculation.js"
import { SUPPORTED_TAX_YEAR } from "./calculators/tax-brackets.js"

export interface TaxTool {
  readonly name: string
  readonly description: string
  readonly input_schema: Record<string, unknown>
  readonly handler: (input: any) => unknown
}

// ─── Shared schema fragments ────────────────────────────────────────

const FILING_STATUS = {
  type: "string" as const,
  enum: [
    "single",
    "married_filing_jointly",
    "married_filing_separately",
    "head_of_household",
  ],
} as const

const parseFormInputSchema = {
  type: "object" as const,
  additionalProperties: false,
  properties: {
    userId: { type: "string" as const, description: "User identifier" },
    taxYear: {
      type: "number" as const,
      description: `Tax year. Only ${SUPPORTED_TAX_YEAR} rates and thresholds are built in; other years are rejected rather than silently computed with the wrong figures.`,
    },
    rawData: { type: "object" as const, description: "Raw form data with field values" },
  },
  required: ["userId", "taxYear", "rawData"],
}

const incomeSummarySchema = {
  type: "object" as const,
  additionalProperties: false,
  properties: {
    wages: { type: "number" as const },
    ordinaryDividends: { type: "number" as const },
    qualifiedDividends: { type: "number" as const },
    interestIncome: { type: "number" as const },
    taxExemptInterest: { type: "number" as const },
    shortTermGains: { type: "number" as const },
    longTermGains: { type: "number" as const },
    businessIncome: { type: "number" as const },
    rentalIncome: { type: "number" as const },
    otherIncome: { type: "number" as const },
    totalWithholding: { type: "number" as const },
    estimatedPayments: { type: "number" as const },
    deductions: { type: "number" as const },
    foreignTaxCredit: { type: "number" as const },
  },
  required: [
    "wages",
    "ordinaryDividends",
    "qualifiedDividends",
    "interestIncome",
    "taxExemptInterest",
    "shortTermGains",
    "longTermGains",
    "businessIncome",
    "rentalIncome",
    "otherIncome",
    "totalWithholding",
    "estimatedPayments",
    "deductions",
    "foreignTaxCredit",
  ],
}

const taxLotSchema = {
  type: "object" as const,
  properties: {
    id: { type: "string" as const },
    symbol: { type: "string" as const },
    dateAcquired: { type: "string" as const },
    quantity: { type: "number" as const },
    costBasisPerShare: { type: "number" as const },
    totalCostBasis: { type: "number" as const },
    adjustedBasis: { type: "number" as const },
    washSaleAdjustment: { type: "number" as const },
    accountId: { type: "string" as const },
  },
  required: [
    "id",
    "symbol",
    "dateAcquired",
    "quantity",
    "costBasisPerShare",
    "totalCostBasis",
    "adjustedBasis",
    "washSaleAdjustment",
    "accountId",
  ],
}

/** Build a document-parsing tool — they all share one input shape. */
function parser(name: string, description: string, handler: (input: any) => unknown): TaxTool {
  return { name, description, input_schema: parseFormInputSchema, handler }
}

// ─── Registry ────────────────────────────────────────────────────────

export const TAX_TOOLS: ReadonlyArray<TaxTool> = [
  // Document parsers (15)
  parser(
    "tax_parse_1099b",
    "Parse 1099-B data (proceeds, cost basis, wash sales, gain type). Returns structured transactions with validation warnings.",
    parse1099B,
  ),
  parser(
    "tax_parse_1099div",
    "Parse 1099-DIV data (ordinary/qualified dividends, capital gain distributions, foreign tax). Returns structured dividend income.",
    parse1099DIV,
  ),
  parser(
    "tax_parse_1099int",
    "Parse 1099-INT data (interest income, bond premiums, tax-exempt interest). Returns structured interest income.",
    parse1099INT,
  ),
  parser(
    "tax_parse_w2",
    "Parse W-2 data (wages, withholding, Social Security, Medicare, Box 12 codes). Returns structured wage/tax statement.",
    parseW2,
  ),
  parser(
    "tax_parse_k1",
    "Parse Schedule K-1 data (partnership pass-through income, gains, deductions, guaranteed payments). Returns structured K-1.",
    parseK1,
  ),
  parser(
    "tax_parse_1040",
    "Parse Form 1040 data (main federal return — income, deductions, taxable income, total tax, payments, balance due). Returns structured 1040 with validation.",
    parse1040,
  ),
  parser(
    "tax_parse_schedule_a",
    "Parse Schedule A data (itemized deductions — medical, SALT, mortgage interest, charitable contributions). Returns structured deductions.",
    parseScheduleA,
  ),
  parser(
    "tax_parse_schedule_b",
    "Parse Schedule B data (interest payors, dividend payors, foreign account/trust reporting). Returns structured interest and dividend income.",
    parseScheduleB,
  ),
  parser(
    "tax_parse_schedule_c",
    "Parse Schedule C data (self-employment — gross receipts, 23 expense categories, net profit/loss). Returns structured business income.",
    parseScheduleC,
  ),
  parser(
    "tax_parse_schedule_d",
    "Parse Schedule D data (capital gains netting — ST/LT from Form 8949 and K-1, loss carryovers, capital gain distributions). Returns net gain/loss.",
    parseScheduleD,
  ),
  parser(
    "tax_parse_schedule_e",
    "Parse Schedule E data (rental properties with 15 expense categories, partnership/S-Corp pass-through income). Returns rental and partnership totals.",
    parseScheduleE,
  ),
  parser(
    "tax_parse_schedule_se",
    "Parse Schedule SE data (self-employment tax — SS/Medicare tax computation, deductible half). Returns SE tax breakdown.",
    parseScheduleSE,
  ),
  parser(
    "tax_parse_form_8949",
    "Parse Form 8949 data (sales and dispositions — Part I short-term, Part II long-term, proceeds, basis, adjustments, gain/loss per transaction).",
    parseForm8949,
  ),
  parser(
    "tax_parse_state_return",
    "Parse state tax return data (generic format for CA 540, NY IT-201, etc. — state AGI, deductions, tax, credits, withholding, balance due).",
    parseStateReturn,
  ),
  parser(
    "tax_parse_form_6251",
    "Parse Form 6251 data (Alternative Minimum Tax — AMTI, exemption, phaseout, tentative minimum tax, AMT due).",
    parseForm6251,
  ),

  // Strategy and estimation (5)
  {
    name: "tax_estimate_liability",
    description:
      `Calculate estimated federal and state tax liability using progressive ${SUPPORTED_TAX_YEAR} brackets. Includes ordinary tax, LTCG/qualified dividend tax, NIIT, and self-employment tax. Deterministic — an estimate, not filing advice.`,
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        userId: { type: "string" as const },
        taxYear: {
          type: "number" as const,
          description: `Tax year. Only ${SUPPORTED_TAX_YEAR} is supported.`,
        },
        filingStatus: FILING_STATUS,
        state: { type: "string" as const, description: "Two-letter state code (optional)" },
        income: incomeSummarySchema,
      },
      required: ["userId", "taxYear", "filingStatus", "income"],
    },
    handler: estimateLiability,
  },
  {
    name: "tax_find_tlh_candidates",
    description:
      "Identify tax-loss harvesting opportunities from current positions. Ranks by estimated tax savings and flags wash sale risks. All loss calculations are deterministic.",
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        userId: { type: "string" as const },
        positions: {
          type: "array" as const,
          items: {
            type: "object" as const,
            properties: {
              symbol: { type: "string" as const },
              totalQuantity: { type: "number" as const },
              currentPrice: { type: "number" as const },
              accountId: { type: "string" as const },
              lots: { type: "array" as const, items: taxLotSchema },
            },
          },
        },
        minLoss: {
          type: "number" as const,
          description: "Minimum unrealized loss threshold (default: $100)",
        },
        marginalRate: { type: "number" as const, description: "Marginal tax rate (default: 0.32)" },
        avoidWashSaleDays: { type: "number" as const },
        recentSales: {
          type: "array" as const,
          items: {
            type: "object" as const,
            properties: {
              symbol: { type: "string" as const },
              saleDate: { type: "string" as const },
            },
          },
        },
      },
      required: ["userId", "positions"],
    },
    handler: findTlhCandidates,
  },
  {
    name: "tax_check_wash_sales",
    description:
      "Validate wash sale rule compliance. Checks the 61-day window (30 days before and after a sale) for substantially identical purchases. Returns violations with disallowed loss amounts.",
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        userId: { type: "string" as const },
        sales: {
          type: "array" as const,
          items: {
            type: "object" as const,
            properties: {
              lotId: { type: "string" as const },
              symbol: { type: "string" as const },
              saleDate: { type: "string" as const },
              loss: { type: "number" as const },
            },
            required: ["lotId", "symbol", "saleDate", "loss"],
          },
        },
        purchases: {
          type: "array" as const,
          items: {
            type: "object" as const,
            properties: {
              lotId: { type: "string" as const },
              symbol: { type: "string" as const },
              purchaseDate: { type: "string" as const },
              quantity: { type: "number" as const },
              costBasis: { type: "number" as const },
            },
            required: ["lotId", "symbol", "purchaseDate", "quantity", "costBasis"],
          },
        },
      },
      required: ["userId", "sales", "purchases"],
    },
    handler: checkWashSalesHandler,
  },
  {
    name: "tax_lot_selection",
    description:
      "Compare FIFO, LIFO, and specific lot identification strategies for a proposed sale. Shows gain/loss breakdown and estimated tax impact for each method.",
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        userId: { type: "string" as const },
        symbol: { type: "string" as const },
        quantityToSell: { type: "number" as const },
        currentPrice: { type: "number" as const },
        lots: { type: "array" as const, items: taxLotSchema },
        methods: {
          type: "array" as const,
          items: { type: "string" as const, enum: ["fifo", "lifo", "specific_id"] },
        },
        marginalRate: {
          type: "number" as const,
          description: "Marginal ordinary income rate (default: 0.32)",
        },
        longTermRate: {
          type: "number" as const,
          description: "Long-term capital gains rate (default: 0.15)",
        },
      },
      required: ["userId", "symbol", "quantityToSell", "currentPrice", "lots"],
    },
    handler: lotSelection,
  },
  {
    name: "tax_quarterly_estimate",
    description:
      "Calculate quarterly estimated tax payments with safe harbor analysis. Determines payment schedule, underpayment risk, and suggested next payment amount.",
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        userId: { type: "string" as const },
        taxYear: {
          type: "number" as const,
          description: `Tax year. Only ${SUPPORTED_TAX_YEAR} is supported.`,
        },
        filingStatus: FILING_STATUS,
        projectedIncome: incomeSummarySchema,
        priorYearTax: {
          type: "number" as const,
          description: "Total tax from prior year return",
        },
        quarterlyPaymentsMade: {
          type: "array" as const,
          items: {
            type: "object" as const,
            properties: {
              quarter: { type: "number" as const, enum: [1, 2, 3, 4] },
              amount: { type: "number" as const },
              datePaid: { type: "string" as const },
            },
            required: ["quarter", "amount", "datePaid"],
          },
        },
      },
      required: [
        "userId",
        "taxYear",
        "filingStatus",
        "projectedIncome",
        "priorYearTax",
        "quarterlyPaymentsMade",
      ],
    },
    handler: quarterlyEstimate,
  },

  // Calculators (3)
  {
    name: "tax_compute_schedule_d",
    description:
      "Compute Schedule D capital gains netting with loss carryover. Caps the deduction at $3,000 ($1,500 MFS) and preserves short/long-term character in the carryover. All arithmetic is deterministic.",
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        shortTermGainLoss: { type: "number" as const, description: "Net short-term gain or loss" },
        longTermGainLoss: { type: "number" as const, description: "Net long-term gain or loss" },
        capitalLossCarryover: {
          type: "object" as const,
          properties: {
            shortTerm: { type: "number" as const },
            longTerm: { type: "number" as const },
          },
          required: ["shortTerm", "longTerm"],
        },
        capitalGainDistributions: {
          type: "number" as const,
          description: "Capital gain distributions (default: 0)",
        },
        filingStatus: {
          ...FILING_STATUS,
          description: "Filing status (affects the loss cap for MFS)",
        },
      },
      required: ["shortTermGainLoss", "longTermGainLoss", "capitalLossCarryover"],
    },
    handler: (input) => computeScheduleD(input, input.filingStatus),
  },
  {
    name: "tax_compute_state_tax",
    description:
      "Compute state income tax using progressive brackets for CA, NY, NJ, IL, PA, MA, TX, and FL. Returns tax, effective and marginal rates, and bracket detail. All arithmetic is deterministic.",
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        stateCode: {
          type: "string" as const,
          description: "Two-letter state code (e.g. CA, NY, TX)",
        },
        taxableIncome: { type: "number" as const, description: "State taxable income" },
        filingStatus: FILING_STATUS,
      },
      required: ["stateCode", "taxableIncome", "filingStatus"],
    },
    handler: (input) => computeStateTax(input.stateCode, input.taxableIncome, input.filingStatus),
  },
  {
    name: "tax_compute_amt",
    description:
      "Compute Alternative Minimum Tax (Form 6251). Adds back SALT, private activity bond interest, and the ISO bargain element; applies the exemption with phaseout; 26%/28% rate structure. All arithmetic is deterministic.",
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        taxableIncome: {
          type: "number" as const,
          description: "Taxable income from Form 1040 line 15",
        },
        filingStatus: FILING_STATUS,
        stateAndLocalTaxDeduction: {
          type: "number" as const,
          description: "SALT deduction to add back",
        },
        taxExemptInterestFromPABs: {
          type: "number" as const,
          description: "Private activity bond interest",
        },
        incentiveStockOptionBargainElement: {
          type: "number" as const,
          description: "ISO bargain element",
        },
        otherAdjustments: { type: "number" as const, description: "Other AMT adjustments" },
        regularTax: { type: "number" as const, description: "Regular tax from Form 1040" },
      },
      required: [
        "taxableIncome",
        "filingStatus",
        "stateAndLocalTaxDeduction",
        "taxExemptInterestFromPABs",
        "incentiveStockOptionBargainElement",
        "otherAdjustments",
        "regularTax",
      ],
    },
    handler: computeAmt,
  },
]
