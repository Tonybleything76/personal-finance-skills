import { describe, it, expect } from 'vitest'
import { TAX_TOOLS } from '../src/tool-registry.js'
import {
  assertSupportedTaxYear,
  SUPPORTED_TAX_YEAR,
  UnsupportedTaxYearError,
} from '../src/calculators/tax-brackets.js'

describe('tool registry', () => {
  it('exposes every tool with a unique name', () => {
    const names = TAX_TOOLS.map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('names every tool with the tax_ prefix', () => {
    for (const tool of TAX_TOOLS) {
      expect(tool.name).toMatch(/^tax_[a-z0-9_]+$/)
    }
  })

  it('gives every tool an object schema and a callable handler', () => {
    for (const tool of TAX_TOOLS) {
      expect(tool.input_schema.type, tool.name).toBe('object')
      expect(typeof tool.handler, tool.name).toBe('function')
      expect(tool.description.length, tool.name).toBeGreaterThan(20)
    }
  })

  it('declares every required property in properties', () => {
    // A required key absent from properties is unsatisfiable — the model can
    // never produce a valid call.
    for (const tool of TAX_TOOLS) {
      const schema = tool.input_schema as {
        properties?: Record<string, unknown>
        required?: readonly string[]
      }
      for (const key of schema.required ?? []) {
        expect(Object.keys(schema.properties ?? {}), `${tool.name}.${key}`).toContain(key)
      }
    }
  })
})

describe('assertSupportedTaxYear', () => {
  // Nothing in this engine selects constants by year, so an unguarded taxYear
  // would return SUPPORTED_TAX_YEAR figures under whatever label was asked for.

  it('accepts the supported year', () => {
    expect(() => assertSupportedTaxYear(SUPPORTED_TAX_YEAR)).not.toThrow()
  })

  it('rejects an earlier year', () => {
    expect(() => assertSupportedTaxYear(2024)).toThrow(UnsupportedTaxYearError)
  })

  it('rejects a later year', () => {
    expect(() => assertSupportedTaxYear(2026)).toThrow(UnsupportedTaxYearError)
  })

  it('names both the requested and the supported year', () => {
    expect(() => assertSupportedTaxYear(2026)).toThrow(/2026/)
    expect(() => assertSupportedTaxYear(2026)).toThrow(new RegExp(String(SUPPORTED_TAX_YEAR)))
  })

  it('ignores a missing taxYear, since most tools do not take one', () => {
    expect(() => assertSupportedTaxYear(undefined)).not.toThrow()
    expect(() => assertSupportedTaxYear(null)).not.toThrow()
  })
})
