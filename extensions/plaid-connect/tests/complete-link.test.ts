import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PlaidApi } from 'plaid'
import { completeLink, LinkNotCompleteError } from '../src/tools/complete-link.js'
import { createLinkToken } from '../src/tools/create-link-token.js'
import type { PlaidConfig } from '../src/config.js'

function mockClient() {
  return {
    linkTokenGet: vi.fn(),
    itemPublicTokenExchange: vi.fn(),
    linkTokenCreate: vi.fn(),
  } as unknown as PlaidApi & Record<string, ReturnType<typeof vi.fn>>
}

const config: PlaidConfig = {
  clientId: 'id',
  secret: 'secret',
  env: 'production',
  clientName: 'Personal Finance',
  countryCodes: ['US'],
}

const exchangeOk = {
  data: { access_token: 'access-sandbox-REAL-TOKEN', item_id: 'item-1', request_id: 'req-1' },
}

function sessionsResponse(link_sessions: unknown[]) {
  return { data: { link_sessions, metadata: {}, request_id: 'req-0' } }
}

let client: ReturnType<typeof mockClient>
beforeEach(() => {
  client = mockClient()
  client.itemPublicTokenExchange.mockResolvedValue(exchangeOk)
})

describe('createLinkToken hosted link options", ', () => {
  it('sends hosted_link only when asked, and passes consented products through', async () => {
    client.linkTokenCreate.mockResolvedValue({
      data: { link_token: 'lt-1', expiration: 'later', request_id: 'r', hosted_link_url: 'https://x' },
    })

    const out = await createLinkToken(client, config, {
      userId: 'tony',
      products: ['transactions'],
      additionalConsentedProducts: ['liabilities'],
      hostedLink: true,
    })

    const sent = client.linkTokenCreate.mock.calls[0][0]
    expect(sent.hosted_link).toEqual({})
    expect(sent.additional_consented_products).toEqual(['liabilities'])
    expect(out.hostedLinkUrl).toBe('https://x')
  })

  it('leaves the normal client-side flow untouched by default', async () => {
    client.linkTokenCreate.mockResolvedValue({
      data: { link_token: 'lt-1', expiration: 'later', request_id: 'r' },
    })

    await createLinkToken(client, config, { userId: 'tony', products: ['transactions'] })

    const sent = client.linkTokenCreate.mock.calls[0][0]
    expect(sent.hosted_link).toBeUndefined()
    expect(sent.additional_consented_products).toBeUndefined()
  })
})

describe('completeLink', () => {
  it('reads the public token from item_add_results and stores the access token', async () => {
    client.linkTokenGet.mockResolvedValue(sessionsResponse([
      {
        results: { item_add_results: [{ public_token: 'public-abc', accounts: [{}, {}, {}] }] },
        on_success: { public_token: 'public-abc', metadata: { institution: { name: 'Example Bank' } } },
      },
    ]))

    const stored: string[] = []
    const out = await completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'chase-checking' }, (t) =>
      stored.push(t)
    )

    expect(stored).toEqual(['access-sandbox-REAL-TOKEN'])
    expect(out.handle).toBe('chase-checking')
    expect(out.institution).toBe('Example Bank')
    expect(out.accountCount).toBe(3)
  })

  it('falls back to on_success when item_add_results is absent', async () => {
    client.linkTokenGet.mockResolvedValue(sessionsResponse([
      { on_success: { public_token: 'public-xyz', metadata: { institution: { name: 'Example Brokerage' } } } },
    ]))

    const stored: string[] = []
    await completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'ira' }, (t) => stored.push(t))

    expect(client.itemPublicTokenExchange).toHaveBeenCalledWith({ public_token: 'public-xyz' })
    expect(stored).toHaveLength(1)
  })

  // A user who abandons Link and retries leaves a failed session behind. Taking
  // the first would resurrect the abandoned attempt.
  it('prefers the newest session when an earlier one was abandoned', async () => {
    client.linkTokenGet.mockResolvedValue(sessionsResponse([
      { on_success: null, results: null },
      { on_success: { public_token: 'public-second-try', metadata: null } },
    ]))

    await completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'h' }, () => {})

    expect(client.itemPublicTokenExchange).toHaveBeenCalledWith({ public_token: 'public-second-try' })
  })

  it('never returns the access token, only a hash reference', async () => {
    client.linkTokenGet.mockResolvedValue(sessionsResponse([
      { on_success: { public_token: 'public-abc', metadata: null } },
    ]))

    const out = await completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'h' }, () => {})

    expect(JSON.stringify(out)).not.toContain('access-sandbox-REAL-TOKEN')
    expect(JSON.stringify(out)).not.toContain('public-abc')
    expect(out.accessTokenRef).toMatch(/^plaid_at_[0-9a-f]{16}$/)
  })

  it('tells the user to finish the flow when no session exists yet', async () => {
    client.linkTokenGet.mockResolvedValue(sessionsResponse([]))

    await expect(
      completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'h' }, () => {})
    ).rejects.toThrow(LinkNotCompleteError)
  })

  it('distinguishes started-but-unfinished from never-started', async () => {
    client.linkTokenGet.mockResolvedValue(sessionsResponse([{ on_success: null, results: null }]))

    await expect(
      completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'h' }, () => {})
    ).rejects.toThrow(/1 session\(s\) started, none completed/)
  })

  it('does not swallow a Keychain write failure', async () => {
    client.linkTokenGet.mockResolvedValue(sessionsResponse([
      { on_success: { public_token: 'public-abc', metadata: null } },
    ]))

    await expect(
      completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'h' }, () => {
        throw new Error('keychain is locked')
      })
    ).rejects.toThrow(/keychain is locked/)
  })

  // Same defect existed in exchangeToken: its onAccessToken callback runs
  // inside the try, so a storage failure was reshaped into a Plaid error.
  it('exchangeToken also propagates a storage failure unchanged', async () => {
    const { exchangeToken } = await import('../src/tools/exchange-token.js')

    await expect(
      exchangeToken(client, { userId: 'tony', publicToken: 'public-abc' }, () => {
        throw new Error('keychain is locked')
      })
    ).rejects.toThrow(/keychain is locked/)
  })

  it('still formats a genuine Plaid API error', async () => {
    client.linkTokenGet.mockRejectedValue({
      response: { data: { error_type: 'INVALID_INPUT', error_code: 'INVALID_API_KEYS', error_message: 'bad keys' } },
    })

    await expect(
      completeLink(client, { userId: 'tony', linkToken: 'lt', handle: 'h' }, () => {})
    ).rejects.toMatchObject({ errorType: 'INVALID_INPUT', errorCode: 'INVALID_API_KEYS' })
  })

  it('rejects a handle that is not a valid label', async () => {
    await expect(
      completeLink(client, { userId: 'tony', linkToken: 'lt', handle: '' }, () => {})
    ).rejects.toThrow()
  })
})
