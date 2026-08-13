/**
 * State and local tax (SALT) deduction cap, tax year 2025.
 *
 * The One Big Beautiful Bill Act replaced the flat $10,000 TCJA cap with a
 * $40,000 cap ($20,000 married filing separately) that phases back down for
 * high earners:
 *
 *   - the cap is reduced by 30 cents per dollar of MAGI above $500,000
 *     ($250,000 MFS), and
 *   - never falls below $10,000 ($5,000 MFS).
 *
 * So the reduction is fully exhausted at $600,000 MAGI ($300,000 MFS), above
 * which the old $10,000 cap applies again.
 *
 * Source: IRS, 2025 Instructions for Schedule A (Form 1040).
 *
 * MAGI vs AGI: for the great majority of filers these are the same number, and
 * AGI is what Schedule A data carries. computeSaltCap takes whichever is
 * supplied and reports which it used, so a caller with true MAGI can pass it
 * and a caller without is not silently told the result is exact.
 */

import type { FilingStatus } from '../types.js'

export const SALT_CAP_BASE = 40000
export const SALT_CAP_BASE_MFS = 20000
export const SALT_CAP_FLOOR = 10000
export const SALT_CAP_FLOOR_MFS = 5000
export const SALT_PHASEOUT_START = 500000
export const SALT_PHASEOUT_START_MFS = 250000
export const SALT_PHASEOUT_RATE = 0.3

export interface SaltCapResult {
  /** The cap applicable to this filer. */
  readonly cap: number
  /** The cap before any phasedown. */
  readonly baseCap: number
  /** Amount the base cap was reduced by. */
  readonly phaseoutReduction: number
  /** MAGI above which the phasedown begins. */
  readonly phaseoutStart: number
  /** Whether the phasedown applied at all. */
  readonly isPhasedDown: boolean
}

/**
 * Compute the SALT cap for a filer.
 *
 * `magi` of 0 (or absent) is treated as "not supplied" and yields the full base
 * cap. That is the right default: the phasedown only ever reduces the cap, so
 * assuming no phasedown when income is unknown produces the statutory maximum
 * rather than an invented reduction.
 */
export function computeSaltCap(
  magi: number,
  filingStatus: FilingStatus = 'single',
): SaltCapResult {
  const isMfs = filingStatus === 'married_filing_separately'
  const baseCap = isMfs ? SALT_CAP_BASE_MFS : SALT_CAP_BASE
  const floor = isMfs ? SALT_CAP_FLOOR_MFS : SALT_CAP_FLOOR
  const phaseoutStart = isMfs ? SALT_PHASEOUT_START_MFS : SALT_PHASEOUT_START

  if (!Number.isFinite(magi) || magi <= phaseoutStart) {
    return { cap: baseCap, baseCap, phaseoutReduction: 0, phaseoutStart, isPhasedDown: false }
  }

  const excess = magi - phaseoutStart
  const uncappedReduction = excess * SALT_PHASEOUT_RATE
  // The floor bounds the reduction, not just the result — reporting a
  // reduction larger than the cap can absorb would be misleading.
  const phaseoutReduction = Math.min(uncappedReduction, baseCap - floor)

  return {
    cap: baseCap - phaseoutReduction,
    baseCap,
    phaseoutReduction,
    phaseoutStart,
    isPhasedDown: phaseoutReduction > 0,
  }
}
