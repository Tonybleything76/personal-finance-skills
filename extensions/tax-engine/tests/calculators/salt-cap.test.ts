import { describe, it, expect } from 'vitest'
import { computeSaltCap } from '../../src/calculators/salt-cap.js'

// Figures per the 2025 Instructions for Schedule A (Form 1040): a $40,000 cap
// ($20,000 MFS) reduced by 30 cents per dollar of MAGI above $500,000
// ($250,000 MFS), never falling below $10,000 ($5,000 MFS).

describe('computeSaltCap', () => {
  describe('below the phaseout', () => {
    it('gives the full cap at zero income', () => {
      expect(computeSaltCap(0).cap).toBe(40000)
    })

    it('gives the full cap right up to the threshold', () => {
      expect(computeSaltCap(500000).cap).toBe(40000)
      expect(computeSaltCap(500000).isPhasedDown).toBe(false)
    })

    it('gives MFS half the cap', () => {
      expect(computeSaltCap(0, 'married_filing_separately').cap).toBe(20000)
    })
  })

  describe('phasedown', () => {
    it('reduces by 30 cents per dollar above the threshold', () => {
      // $50,000 over → $15,000 reduction → $25,000 cap.
      const result = computeSaltCap(550000)
      expect(result.cap).toBe(25000)
      expect(result.phaseoutReduction).toBe(15000)
      expect(result.isPhasedDown).toBe(true)
    })

    it('is exhausted exactly at $600,000', () => {
      // $100,000 over × 30% = $30,000, which is the full $40,000 → $10,000 span.
      expect(computeSaltCap(600000).cap).toBe(10000)
    })

    it('phases MFS down from its own threshold', () => {
      // $250,000 threshold, $25,000 over → $7,500 reduction → $12,500 cap.
      expect(computeSaltCap(275000, 'married_filing_separately').cap).toBe(12500)
    })
  })

  describe('floor', () => {
    it('never falls below $10,000 however high the income', () => {
      expect(computeSaltCap(10_000_000).cap).toBe(10000)
    })

    it('never falls below $5,000 for MFS', () => {
      expect(computeSaltCap(10_000_000, 'married_filing_separately').cap).toBe(5000)
    })

    it('caps the reported reduction at what the floor allows', () => {
      // Not the raw 30% of a huge excess — reporting a reduction the cap
      // cannot absorb would misdescribe the result.
      expect(computeSaltCap(10_000_000).phaseoutReduction).toBe(30000)
    })
  })

  describe('degenerate input', () => {
    it('treats a non-finite income as no phasedown', () => {
      expect(computeSaltCap(Number.NaN).cap).toBe(40000)
    })

    it('defaults to the non-MFS cap for an unspecified status', () => {
      expect(computeSaltCap(100000).cap).toBe(40000)
    })
  })
})
