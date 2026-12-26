import { describe, expect, it } from 'vitest'
import { enterAsVisitor, isReadOnly, isVisitor, setWantsLogin, wantsLogin } from '../lib/openAccess'

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } } }

describe('open dashboard access', () => {
  it('remembers when someone chose to sign in', () => {
    const store = memory()
    expect(wantsLogin(store)).toBe(false)
    setWantsLogin(true, store); expect(wantsLogin(store)).toBe(true)
    setWantsLogin(false, store); expect(wantsLogin(store)).toBe(false)
  })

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
