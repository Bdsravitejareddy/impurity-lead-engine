// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { saveSuppliedProfile } from '../data/profileSave'
import { patchContact } from '../data/contactReload'
import { inAppPath } from '../lib/navigate'

// A stand-in database where every request takes `ms` milliseconds, recording what was sent.
function slowDb(tables: Record<string, any[]>, ms = 25) {
  const log: { table: string; op: string; rows: any; filters: string[] }[] = []
  const from = (table: string) => {
    let op = 'select', rows: any = null
    const filters: string[] = []
    const answer = () => new Promise(res => setTimeout(() => {
      if (op === 'select') return res({ data: tables[table] || [], error: null })
      const list = Array.isArray(rows) ? rows : [rows]
      res({ data: list.map((r: any, i: number) => ({ id: `${table}-${i}`, ...r })), error: null })
    }, ms))
    const b: any = {
      select: () => b, order: () => b, limit: () => b, in: () => b, contains: () => b,
      eq: (k: string, v: any) => { filters.push(`${k}=${v}`); return b }, neq: (k: string, v: any) => { filters.push(`${k}!=${v}`); return b },
      insert: (r: any) => { op = 'insert'; rows = r; log.push({ table, op, rows: r, filters }); return b },
      upsert: (r: any) => { op = 'upsert'; rows = r; log.push({ table, op, rows: r, filters }); return b },
      update: (r: any) => { op = 'update'; rows = r; log.push({ table, op, rows: r, filters }); return b },
      delete: () => { op = 'delete'; log.push({ table, op, rows: null, filters }); return b },
      single: () => answer().then((r: any) => ({ ...r, data: op === 'select' ? r.data[0] || null : r.data[0] })),
      maybeSingle: () => answer().then((r: any) => ({ ...r, data: r.data[0] || null })),
      then: (ok: any, bad: any) => answer().then(ok, bad),
    }
    return b
  }
  return { db: { from }, log }
}

const profile = {
  claims: ['Current title: Head of Quality'], currentTitle: 'Head of Quality', currentCompany: 'Acme Bio', headline: '', about: 'Quality leader.',
  location: '', skills: [], certifications: [], activities: [], themes: ['quality'], keywords: [], works: [],
  positions: [{ title: 'Head of Quality', company_name: 'Acme Bio', start_date: '2020-01', end_date: '', attribution: 'PERSON_DIRECT', confidence: 0.9 },
    { title: 'QC Manager', company_name: 'Beta Pharma', start_date: '2015-01', end_date: '2019-12', attribution: 'PERSON_DIRECT', confidence: 0.9 }],
  education: [{ institution: 'State University', degree: 'MSc', end_date: '2014', confidence: 0.85 }],
}
const contact = { id: 'c1', name: 'Dana Kowalski', title: 'QA Lead', function: null, profile_url: null }

describe('faster profile save', () => {
  it('saves everything in a few round trips, even when each request is slow', async () => {
    const { db, log } = slowDb({ contact_sources: [{ id: 'old1', url: 'manual://c1/profile' }], contact_problems: [], contact_jtbd: [] }, 25)
    const t = Date.now()
    const r = await saveSuppliedProfile(db, contact, { name: 'Dana Kowalski', raw: 'copied page', url: 'https://www.linkedin.com/in/dana-k', profile })
    const took = Date.now() - t
    expect(r.positions).toBe(2)
    expect(took).toBeLessThan(25 * 8)   // about 5 round trips (was 25+)
    const tables = log.map(l => `${l.table}:${l.op}`)
    expect(tables).toContain('contact_positions:insert')
    expect(tables).toContain('contact_education:insert')
    // Already-replaced pastes are not cleared again.
    expect(log.some(l => l.table === 'contact_sources' && l.op === 'update' && l.rows?.status === 'REJECTED')).toBe(true)
    // Marked in progress first, finished last.
    expect(log.find(l => l.table === 'contact_sources' && l.op === 'upsert')!.rows.processing_status).toBe('PROCESSING')
    expect(log[log.length - 1]).toMatchObject({ table: 'contact_sources', op: 'update', rows: { processing_status: 'COMPLETED' } })
  })
  it('a save that was cut short is redone in full', async () => {
    const { hashText } = await import('../data/profileSave')
    const prev = { id: 'src1', status: 'USED', content_hash: hashText('copied page'), processing_status: 'PROCESSING', extraction_json: { parser_version: (await import('../data/contactIntelligence')).PROFILE_PARSER_VERSION } }
    const { db, log } = slowDb({ contact_sources: [prev], contact_problems: [], contact_jtbd: [] }, 1)
    await saveSuppliedProfile(db, contact, { name: 'Dana Kowalski', raw: 'copied page', url: 'https://www.linkedin.com/in/dana-k', profile, partial: true })
    expect(log.some(l => l.table === 'contact_positions' && l.op === 'delete')).toBe(true)
    expect(log.some(l => l.table === 'contact_positions' && l.op === 'insert')).toBe(true)
  })
  it('the same copy saved completely is not written twice', async () => {
    const { hashText } = await import('../data/profileSave')
    const prev = { id: 'src1', status: 'USED', content_hash: hashText('copied page'), processing_status: 'COMPLETED', extraction_json: { parser_version: (await import('../data/contactIntelligence')).PROFILE_PARSER_VERSION } }
    const { db, log } = slowDb({ contact_sources: [prev], contact_problems: [], contact_jtbd: [] }, 1)
    await saveSuppliedProfile(db, contact, { name: 'Dana Kowalski', raw: 'copied page', url: 'https://www.linkedin.com/in/dana-k', profile, partial: true })
    expect(log.some(l => l.table === 'contact_positions')).toBe(false)
  })
})

describe('contact page updates after a save', () => {
  it('replaces one contact everywhere it appears', () => {
    const data = { canonicalContacts: [{ id: 'c1', title: 'old' }, { id: 'c2', title: 'x' }], leads: [{ contacts: [{ id: 'c1', title: 'old' }] }, { contacts: [{ id: 'c3' }] }] }
    const next = patchContact(data, 'c1', { contact: { title: 'Head of Quality', display_name: 'Dana Kowalski' }, intelligence: { positions: [1, 2] } })
    expect(next.canonicalContacts[0]).toMatchObject({ title: 'Head of Quality', name: 'Dana Kowalski', intelligence: { positions: [1, 2] } })
    expect(next.canonicalContacts[1]).toBe(data.canonicalContacts[1])
    expect(next.leads[0].contacts[0].title).toBe('Head of Quality')
    expect(next.leads[1]).toBe(data.leads[1])
  })
})

describe('contact links open without reloading', () => {
  const click = (html: string, extra: any = {}) => { document.body.innerHTML = html; return inAppPath({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: document.querySelector('span,a'), ...extra }, window.location.origin) }
  it('only plain clicks on contact links', () => {
    expect(click('<a href="/contacts/c1"><span>Dana</span></a>')).toBe('/contacts/c1')
    expect(click('<a href="/contacts/c1">Dana</a>', { metaKey: true })).toBeNull()
    expect(click('<a href="/contacts/c1" target="_blank">Dana</a>')).toBeNull()
    expect(click('<a href="https://www.linkedin.com/in/x">LinkedIn</a>')).toBeNull()
    expect(click('<a href="/opportunities/x">Opp</a>')).toBeNull()
  })
})
