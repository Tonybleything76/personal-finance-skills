import { describe, it, expect } from 'vitest'
import { computeAmt } from '../../src/calculators/amt-calculation.js'
import type { AmtInput } from '../../src/calculators/amt-calculation.js'

// ── Helper to build input with defaults ──────────────────────────────

function buildInput(overrides: Partial<AmtInput> = {}): AmtInput {
  return {
    taxableIncome: 200000,
    filingStatus: 'single',
    stateAndLocalTaxDeduction: 0,
    taxExemptInterestFromPABs: 0,
    incentiveStockOptionBargainElement: 0,
    otherAdjustments: 0,
    regularTax: 40000,
    ...overrides,
  }
}

describe('computeAmt', () => {
  // ── No AMT (regular tax exceeds TMT) ───────────────────────────────

  it('returns zero AMT when regular tax exceeds TMT', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 150000,
        regularTax: 50000,
      })
    )

    expect(result.alternativeMinimumTax).toBe(0)
    expect(result.isSubjectToAmt).toBe(false)
  })

  // ── AMT triggered by ISO exercise ──────────────────────────────────

  it('triggers AMT from large ISO bargain element', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 200000,
        incentiveStockOptionBargainElement: 300000,
        regularTax: 35000,
      })
    )

    // AMTI = 200000 + 300000 = 500000
    // Exemption: 88100 (single, no phaseout since 500000 < 626350)
    // AMT base: 500000 - 88100 = 411900
    // TMT: 239100 * 0.26 + (411900 - 239100) * 0.28
    //     = 62166 + 48384 = 110550
    // AMT = 110550 - 35000 = 75550
    expect(result.amti).toBe(500000)
    expect(result.reducedExemption).toBe(88100)
    expect(result.amtBase).toBe(411900)
    expect(result.tentativeMinimumTax).toBeCloseTo(110550, 0)
    expect(result.alternativeMinimumTax).toBeCloseTo(75550, 0)
    expect(result.isSubjectToAmt).toBe(true)
  })

  // ── AMT triggered by SALT add-back ─────────────────────────────────

  it('triggers AMT from SALT deduction add-back', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 300000,
        stateAndLocalTaxDeduction: 50000,
        regularTax: 60000,
      })
    )

    // AMTI = 300000 + 50000 = 350000
    expect(result.amti).toBe(350000)
    expect(result.isSubjectToAmt).toBe(result.alternativeMinimumTax > 0)
  })

  // ── Exemption phaseout ─────────────────────────────────────────────

  it('reduces exemption when AMTI exceeds phaseout threshold', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 700000,
        stateAndLocalTaxDeduction: 10000,
        regularTax: 150000,
      })
    )

    // AMTI = 700000 + 10000 = 710000
    // Excess over phaseout: 710000 - 626350 = 83650
    // Reduction: 83650 * 0.25 = 20912.50
    // Reduced exemption: 88100 - 20912.50 = 67187.50
    expect(result.amti).toBe(710000)
    expect(result.reducedExemption).toBeCloseTo(67187.50, 0)
    expect(result.reducedExemption).toBeLessThan(result.exemptionAmount)
  })

  // ── Full exemption phaseout (very high income) ─────────────────────

  it('fully phases out exemption for very high income', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 1500000,
        stateAndLocalTaxDeduction: 10000,
        regularTax: 400000,
      })
    )

    // AMTI = 1500000 + 10000 = 1510000
    // Excess: 1510000 - 626350 = 883650
    // Reduction: 883650 * 0.25 = 220912.50 > 88100
    // Reduced exemption: max(0, 88100 - 225162.50) = 0
    expect(result.reducedExemption).toBe(0)
    expect(result.amtBase).toBe(result.amti)
  })

  // ── MFJ vs Single vs MFS different parameters ─────────────────────

  it('uses higher exemption for MFJ', () => {
    const singleResult = computeAmt(
      buildInput({ filingStatus: 'single' })
    )
    const mfjResult = computeAmt(
      buildInput({ filingStatus: 'married_filing_jointly' })
    )

    expect(mfjResult.exemptionAmount).toBe(137000)
    expect(singleResult.exemptionAmount).toBe(88100)
    expect(mfjResult.exemptionAmount).toBeGreaterThan(singleResult.exemptionAmount)
  })

  it('uses lower exemption for MFS', () => {
    const result = computeAmt(
      buildInput({ filingStatus: 'married_filing_separately' })
    )

    expect(result.exemptionAmount).toBe(68500)
  })

  it('uses same exemption for HOH as single', () => {
    const singleResult = computeAmt(
      buildInput({ filingStatus: 'single' })
    )
    const hohResult = computeAmt(
      buildInput({ filingStatus: 'head_of_household' })
    )

    expect(hohResult.exemptionAmount).toBe(singleResult.exemptionAmount)
  })

  it('uses lower bracket threshold for MFS ($119,550)', () => {
    const mfsResult = computeAmt(
      buildInput({
        filingStatus: 'married_filing_separately',
        taxableIncome: 400000,
        incentiveStockOptionBargainElement: 200000,
        regularTax: 80000,
      })
    )

    // AMTI = 400000 + 200000 = 600000
    // Exemption: 68500 (no phaseout since 600000 < 626350)
    // AMT base: 600000 - 68500 = 531500
    // TMT: 119550 * 0.26 + (531500 - 119550) * 0.28
    //     = 31083 + 115346 = 146429
    expect(mfsResult.amtBase).toBe(531500)
    expect(mfsResult.tentativeMinimumTax).toBeCloseTo(146429, 0)
  })

  // ── 26%/28% bracket boundary ───────────────────────────────────────

  it('applies 26% rate when AMT base is below threshold', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 250000,
        regularTax: 0, // force AMT to be positive
      })
    )

    // AMTI = 250000
    // AMT base = 250000 - 88100 = 161900 (< 239100)
    // TMT = 161900 * 0.26 = 42094
    expect(result.amtBase).toBe(161900)
    expect(result.tentativeMinimumTax).toBe(42094)
  })

  it('applies 28% rate above threshold', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 500000,
        incentiveStockOptionBargainElement: 100000,
        regularTax: 0, // force AMT to be positive
      })
    )

    // AMTI = 500000 + 100000 = 600000
    // AMT base = 600000 - 88100 = 511900
    // TMT = 239100 * 0.26 + (511900 - 239100) * 0.28
    //     = 62166 + 76384 = 138550
    expect(result.tentativeMinimumTax).toBeCloseTo(138550, 0)
  })

  // ── Zero AMT adjustments ───────────────────────────────────────────

  it('handles zero adjustments with no AMT', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 100000,
        stateAndLocalTaxDeduction: 0,
        taxExemptInterestFromPABs: 0,
        incentiveStockOptionBargainElement: 0,
        otherAdjustments: 0,
        regularTax: 50000,
      })
    )

    // AMTI = 100000, below exemption so AMT base = max(0, 100000 - 88100) = 11900
    // TMT = 11900 * 0.26 = 3094
    // AMT = max(0, 3094 - 50000) = 0
    expect(result.amti).toBe(100000)
    expect(result.alternativeMinimumTax).toBe(0)
    expect(result.isSubjectToAmt).toBe(false)
  })

  // ── High income with all adjustments ───────────────────────────────

  it('computes correctly with all adjustment types present', () => {
    const result = computeAmt(
      buildInput({
        taxableIncome: 400000,
        filingStatus: 'single',
        stateAndLocalTaxDeduction: 30000,
        taxExemptInterestFromPABs: 15000,
        incentiveStockOptionBargainElement: 200000,
        otherAdjustments: 5000,
        regularTax: 90000,
      })
    )

    // AMTI = 400000 + 30000 + 15000 + 200000 + 5000 = 650000
    // Excess over phaseout: 650000 - 626350 = 23650
    // Reduction: 23650 * 0.25 = 5912.50
    // Reduced exemption: 88100 - 5912.50 = 82187.50
    // AMT base: 650000 - 82187.50 = 567812.50
    // TMT: 239100 * 0.26 + (567812.50 - 239100) * 0.28
    //     = 62166 + 92039.50 = 154205.50
    // AMT: 154205.50 - 90000 = 64205.50
    expect(result.amti).toBe(650000)
    expect(result.reducedExemption).toBeCloseTo(82187.50, 0)
    expect(result.alternativeMinimumTax).toBeCloseTo(64205.50, 0)
    expect(result.isSubjectToAmt).toBe(true)
  })

  // ── Phaseout start stored correctly ────────────────────────────────

  it('reports correct phaseout start for each filing status', () => {
    const single = computeAmt(buildInput({ filingStatus: 'single' }))
    const mfj = computeAmt(buildInput({ filingStatus: 'married_filing_jointly' }))
    const mfs = computeAmt(buildInput({ filingStatus: 'married_filing_separately' }))

    // 2025 figures per the IRS Instructions for Form 6251.
    expect(single.exemptionPhaseoutStart).toBe(626350)
    expect(mfj.exemptionPhaseoutStart).toBe(1252700)
    expect(mfs.exemptionPhaseoutStart).toBe(626350)
  })
})
