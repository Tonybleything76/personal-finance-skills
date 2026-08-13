/**
 * Alternative Minimum Tax (AMT) computation for 2025 tax year.
 * Handles AMTI calculation, exemption phaseouts, and two-tier
 * AMT rate structure (26% / 28%).
 *
 * All math uses decimal.ts to avoid floating-point drift.
 */

import { add, subtract, clampMin, applyRate } from './decimal.js'
import type { FilingStatus } from '../types.js'

// ─── Public Types ────────────────────────────────────────────────────

export interface AmtInput {
  readonly taxableIncome: number
  readonly filingStatus: FilingStatus
  readonly stateAndLocalTaxDeduction: number
  readonly taxExemptInterestFromPABs: number
  readonly incentiveStockOptionBargainElement: number
  readonly otherAdjustments: number
  readonly regularTax: number
}

export interface AmtResult {
  readonly amti: number
  readonly exemptionAmount: number
  readonly exemptionPhaseoutStart: number
  readonly reducedExemption: number
  readonly amtBase: number
  readonly tentativeMinimumTax: number
  readonly alternativeMinimumTax: number
  readonly isSubjectToAmt: boolean
}

// ─── 2025 AMT Parameters ────────────────────────────────────────────

interface AmtParams {
  readonly exemption: number
  readonly phaseoutStart: number
  readonly bracketThreshold: number
}

/**
 * AMT parameters, tax year 2025, per the IRS Instructions for Form 6251:
 *
 *   exemption        $88,100 single/HoH, $137,000 MFJ, $68,500 MFS
 *   phaseout start   $626,350, $1,252,700 MFJ
 *   26%/28% split    $239,100 taxable excess, $119,550 MFS
 *
 * The exemptions were already the 2025 figures, but the phaseout starts were
 * 2024's ($609,350 / $1,218,700) and the rate split was neither year's — a
 * mixed vintage that produced plausible numbers with no single year's law
 * behind them.
 */
const AMT_PARAMS: Record<FilingStatus, AmtParams> = {
  single: {
    exemption: 88100,
    phaseoutStart: 626350,
    bracketThreshold: 239100,
  },
  head_of_household: {
    exemption: 88100,
    phaseoutStart: 626350,
    bracketThreshold: 239100,
  },
  married_filing_jointly: {
    exemption: 137000,
    phaseoutStart: 1252700,
    bracketThreshold: 239100,
  },
  married_filing_separately: {
    exemption: 68500,
    phaseoutStart: 626350,
    bracketThreshold: 119550,
  },
}

const AMT_RATE_LOW = 0.26
const AMT_RATE_HIGH = 0.28
const PHASEOUT_RATE = 0.25

// ─── Helpers ─────────────────────────────────────────────────────────

function computeAmti(input: AmtInput): number {
  return add(
    add(
      add(input.taxableIncome, input.stateAndLocalTaxDeduction),
      input.taxExemptInterestFromPABs
    ),
    add(input.incentiveStockOptionBargainElement, input.otherAdjustments)
  )
}

function computeReducedExemption(
  amti: number,
  exemption: number,
  phaseoutStart: number
): number {
  if (amti <= phaseoutStart) {
    return exemption
  }

  const excess = subtract(amti, phaseoutStart)
  const reduction = applyRate(excess, PHASEOUT_RATE)
  return clampMin(subtract(exemption, reduction), 0)
}

function computeTentativeMinimumTax(
  amtBase: number,
  bracketThreshold: number
): number {
  if (amtBase <= bracketThreshold) {
    return applyRate(amtBase, AMT_RATE_LOW)
  }

  const lowTierTax = applyRate(bracketThreshold, AMT_RATE_LOW)
  const highTierAmount = subtract(amtBase, bracketThreshold)
  const highTierTax = applyRate(highTierAmount, AMT_RATE_HIGH)
  return add(lowTierTax, highTierTax)
}

// ─── Main Computation ────────────────────────────────────────────────

export function computeAmt(input: AmtInput): AmtResult {
  const params = AMT_PARAMS[input.filingStatus]

  const amti = computeAmti(input)

  const reducedExemption = computeReducedExemption(
    amti,
    params.exemption,
    params.phaseoutStart
  )

  const amtBase = clampMin(subtract(amti, reducedExemption), 0)

  const tentativeMinimumTax = computeTentativeMinimumTax(
    amtBase,
    params.bracketThreshold
  )

  const alternativeMinimumTax = clampMin(
    subtract(tentativeMinimumTax, input.regularTax),
    0
  )

  return {
    amti,
    exemptionAmount: params.exemption,
    exemptionPhaseoutStart: params.phaseoutStart,
    reducedExemption,
    amtBase,
    tentativeMinimumTax,
    alternativeMinimumTax,
    isSubjectToAmt: alternativeMinimumTax > 0,
  }
}
