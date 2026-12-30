import { describe, expect, it } from 'vitest'
import { inferEvidenceJtbd, inferProfileJtbd } from '../data/contactIntelligence'
import { saveSuppliedProfile } from '../data/profileSave'
import { cleanLinkedInCopy } from '../lib/clipboardProfile'
import { sameTitle, findConflicts } from '../lib/captureConflicts'

// Made-up papers in the style of an analytical chemist's publication list.
const works = [
  { text: 'Trace LC-MS/MS quantification of an NDSRI in a tablet formulation', label: '"Trace LC-MS/MS quantification of an NDSRI" (2026)', sourceIds: ['w1'] },
  { text: 'Structural elucidation of novel degradation products by HRMS and 2D-NMR', label: '"Structural elucidation of novel degradation products" (2025)', sourceIds: ['w2'] },
  { text: 'Senior Scientific Manager | Analytical R&D Leader | Peptide & Protein Analytics', label: 'their headline' },
]

describe('JTBD and problems from their own work', () => {
  it('gives specific jobs and problems, citing the paper or headline', () => {
    const { jtbd, problems } = inferEvidenceJtbd(works, 'c1', 'src1')
    const statements = jtbd.map(j => j.statement)
    expect(statements).toEqual(expect.arrayContaining([
      expect.stringMatching(/nitrosamine \(NDSRI\)/), expect.stringMatching(/degradation products/), expect.stringMatching(/HRMS and NMR/), expect.stringMatching(/peptide and protein/),
    ]))
    const nitro = jtbd.find(j => /NDSRI/.test(j.statement))!
    expect(nitro.basis).toMatch(/Trace LC-MS\/MS quantification/)
    expect(nitro.source_ids).toEqual(['w1'])
    expect(jtbd.find(j => /peptide/.test(j.statement))!.source_ids).toEqual(['src1'])
    expect(problems.every(p => p.attribution === 'PERSON_DIRECT')).toBe(true)
    expect(jtbd.length).toBeLessThanOrEqual(5)
  })
  it('finds nothing in work with no impurity topic', () => {
    expect(inferEvidenceJtbd([{ text: 'Quarterly sales review', label: 'x' }], 'c1', 's').jtbd).toEqual([])
  })
  it('places a vague title by the headline ("Analytical R&D Leader")', () => {
    const rows = inferProfileJtbd({ currentTitle: 'Sr Scientific Manager', currentCompany: 'Acme Labs', skills: [], about: '', headline: 'Analytical R&D Leader' } as any, 'c1', 's1')
    expect(rows.length).toBe(3)
    expect(rows[0].category).toBe('analytical')
  })
})

describe('saving a paste uses their saved papers', () => {
  it('writes specific JTBD and problems from contact_works', async () => {
    const log: any[] = []
    const tables: Record<string, any[]> = { contact_sources: [], contact_problems: [], contact_jtbd: [],
      contact_works: [{ title: 'Trace LC-MS/MS quantification of an NDSRI in a tablet formulation', work_type: 'PUBLICATION', work_date: '2026-01-01', source_ids: ['w1'] }] }
    const from = (table: string) => {
      let op = 'select', rows: any = null
      const res = () => Promise.resolve(op === 'select' ? { data: tables[table] || [], error: null } : { data: (Array.isArray(rows) ? rows : [rows]).map((r: any, i: number) => ({ id: `${table}-${i}`, ...r })), error: null })
      const b: any = { select: () => b, eq: () => b, neq: () => b, in: () => b, contains: () => b,
        insert: (r: any) => { op = 'insert'; rows = r; log.push({ table, op, rows: r }); return b }, upsert: (r: any) => { op = 'upsert'; rows = r; log.push({ table, op, rows: r }); return b },
        update: (r: any) => { op = 'update'; rows = r; log.push({ table, op, rows: r }); return b }, delete: () => { op = 'delete'; log.push({ table, op }); return b },
        single: () => res().then((r: any) => ({ ...r, data: r.data[0] || null })), maybeSingle: () => res().then((r: any) => ({ ...r, data: op === 'select' ? null : r.data[0] })), then: (a: any, c: any) => res().then(a, c) }
      return b
    }
    const profile = { claims: ['Current title: Sr Scientific Manager'], currentTitle: 'Sr Scientific Manager', currentCompany: 'Acme Labs', headline: 'Analytical R&D Leader | Peptide & Protein Analytics', about: '', location: '', skills: [], certifications: [], activities: [], themes: [], keywords: [], works: [],
      positions: [{ title: 'Sr Scientific Manager', company_name: 'Acme Labs', start_date: '2022-06', end_date: '', attribution: 'PERSON_DIRECT', confidence: 0.9 }], education: [] }
    await saveSuppliedProfile({ from }, { id: 'c1', name: 'Sam Rivera' }, { name: 'Sam Rivera', raw: 'copy', url: 'manual://c1/profile', profile })
    const jtbd = log.filter(l => l.table === 'contact_jtbd' && l.op === 'insert').flatMap(l => l.rows).map((r: any) => r.statement)
    expect(jtbd.some((s: string) => /NDSRI/.test(s))).toBe(true)
    expect(jtbd.some((s: string) => /peptide and protein/.test(s))).toBe(true)
    expect(jtbd.some((s: string) => /Define and maintain analytical methods/.test(s))).toBe(true)
    const problems = log.filter(l => l.table === 'contact_problems' && l.op === 'insert').flatMap(l => l.rows).map((r: any) => r.problem)
    expect(problems).toContain('detecting and controlling nitrosamine (NDSRI) impurities at trace levels')
  })
})

describe('role parsing and conflicts', () => {
  it('keeps a role LinkedIn lists twice only once', () => {
    const copy = ['Sam Rivera', 'Analytical lead', 'Experience', 'Acme Labs', 'Full-time · 15 yrs', 'Sr Scientific Manager', 'Jun 2022 - Present · 3 yrs', 'Hyderabad, India',
      'Acme Labs', 'Full-time · 15 yrs', 'Sr Scientific Manager', 'Jun 2022 - Present · 3 yrs', 'Hyderabad, India', 'Education', 'State University', 'MSc, Chemistry', '2005 - 2007'].join('\n')
    const cleaned = cleanLinkedInCopy(copy, 'Sam Rivera')
    expect(cleaned.match(/Sr Scientific Manager/g)?.length).toBe(1)
  })
  it('text that is not a job title never conflicts', () => {
    expect(sameTitle('15yrs exp AR&D', 'Senior Scientific Manager')).toBe(true)
    expect(sameTitle('QC Manager', 'Head of Regulatory Affairs')).toBe(false)
    const c = findConflicts({ title: 'Senior Scientific Manager', company: 'Acme Labs', positions: [{ title: 'Senior Scientific Manager', company_name: 'Acme Labs', start_date: '2010-02-03', end_date: null, source: 'orcid.org' }], education: [] },
      { currentTitle: 'Sr Scientific Manager', currentCompany: 'Acme Labs', positions: [{ title: '15yrs exp AR&D', company_name: 'Acme Labs', start_date: '2010-02', end_date: '' } as any], education: [] }, 'pasted LinkedIn profile')
    expect(c).toEqual([])
  })
})
