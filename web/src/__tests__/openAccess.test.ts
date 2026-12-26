import { describe, expect, it } from 'vitest'
import { enterAsVisitor, isReadOnly, isVisitor } from '../lib/openAccess'

describe('open dashboard access', () => {
  it('treats anonymous visitors and the guest account as read-only', () => {
    expect(isVisitor({ user: { is_anonymous: true } })).toBe(true)
    expect(isReadOnly({ user: { is_anonymous: true } })).toBe(true)
    expect(isReadOnly({ user: { email: 'guest@svak-intelligence.pages.dev' } })).toBe(true)
    expect(isReadOnly({ user: { email: 'someone@svak.example' } })).toBe(false)
  })

  it('falls back to the login screen when anonymous sign-in is unavailable', async () => {
    expect(await enterAsVisitor({ auth: {} })).toBe(false)
    expect(await enterAsVisitor({ auth: { signInAnonymously: async () => ({ data: { session: null }, error: { message: 'Anonymous sign-ins are disabled' } }) } })).toBe(false)
    expect(await enterAsVisitor({ auth: { signInAnonymously: async () => { throw new Error('network') } } })).toBe(false)
    expect(await enterAsVisitor({ auth: { signInAnonymously: async () => ({ data: { session: { user: { is_anonymous: true } } }, error: null }) } })).toBe(true)
  })
})
