import { afterEach, describe, expect, it, vi } from 'vitest'
import { guardWrites, onNotSaved, setGuestMode } from '../lib/guestMode'

const fakeClient = () => {
  const calls: string[] = []
  const builder = (table: string) => ({
    select: () => Promise.resolve({ data: [{ id: 1, table }], error: null }),
    insert: (row: any) => { calls.push(`insert ${table}`); return { select: () => ({ single: () => Promise.resolve({ data: { id: 'db', ...row }, error: null }) }) } },
    update: () => { calls.push(`update ${table}`); return { eq: () => Promise.resolve({ error: null }) } },
    delete: () => { calls.push(`delete ${table}`); return { eq: () => Promise.resolve({ error: null }) } },
  })
  return { calls, client: { auth: { ok: true }, from: builder } }
}

afterEach(() => setGuestMode(false))

describe('guest mode', () => {
  it('passes everything through when off', async () => {
    const { calls, client } = fakeClient()
    const db = guardWrites(client)
    const saved = await db.from('contact_touches').insert({ note: 'hi' }).select('*').single()
    expect(saved.data).toEqual({ id: 'db', note: 'hi' })
    expect(calls).toEqual(['insert contact_touches'])
    expect(db.auth).toEqual({ ok: true })
  })

  it('skips writes, returns a local copy, and reports what was not saved', async () => {
    const { calls, client } = fakeClient()
    const db = guardWrites(client)
    const told = vi.fn()
    const stop = onNotSaved(told)
    setGuestMode(true)
    const row = await db.from('contact_touches').insert({ note: 'hi' }).select('*').single()
    expect(row.error).toBeNull()
    expect(row.data).toMatchObject({ note: 'hi' })
    expect(typeof row.data.id).toBe('string')
    expect((await db.from('contacts').update({ title: 'x' }).eq('id', 1)).error).toBeNull()
    expect((await db.from('contacts').delete().eq('id', 1)).error).toBeNull()
    expect(calls).toEqual([])
    expect(told.mock.calls.map(c => c[0])).toEqual(['contact_touches', 'contacts', 'contacts'])
    expect((await db.from('contacts').select()).data).toEqual([{ id: 1, table: 'contacts' }])
    stop()
  })
})
