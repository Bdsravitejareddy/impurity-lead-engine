import { describe, expect, it } from 'vitest'
import { fromContacts, fromPublic, mergePeople, parseQuery, research, sameName } from '../lib/research'

const NOW = new Date('2026-12-26T00:00:00Z').getTime()

describe('research', () => {
  it('finds the parent drug inside an impurity name', () => {
    expect(parseQuery('Sitagliptin')).toEqual({ raw: 'Sitagliptin', parent: 'sitagliptin', impurity: false })
    expect(parseQuery('N-Nitroso Sitagliptin')).toMatchObject({ parent: 'sitagliptin', impurity: true })
    expect(parseQuery('Apixaban EP Impurity B')).toMatchObject({ parent: 'apixaban', impurity: true })
    expect(parseQuery('desfluoro-sitagliptin')).toMatchObject({ parent: 'sitagliptin', impurity: true })
    expect(parseQuery('metformin hydrochloride')).toMatchObject({ parent: 'metformin', impurity: false })
  })

  it('matches names with initials and surname-first order', () => {
    expect(sameName('Jia Guo', 'J. Guo')).toBe(true)
    expect(sameName('Guo, Jia', 'Jia Guo')).toBe(true)
    expect(sameName('Jia Guo', 'Wei Guo')).toBe(false)
  })

  it('ranks own contacts tied to the molecule, merges paper authors who are already contacts', async () => {
    const contacts = [
      { id: 'c1', display_name: 'Jia Guo', company: 'Roche', title: 'Analytical Lead', primary_email: 'jia@roche.com', related_molecules: [{ molecule_name: 'Sitagliptin', priority: 'HOT' }] },
      { id: 'c2', display_name: 'Unrelated Person', company: 'Pfizer', related_molecules: [{ molecule_name: 'Apixaban' }] },
    ]
    const companies = [
      { key: 'roche', name: 'Roche', latest: '2025-01-01', reasons: [{ kind: 'fda_application', label: 'FDA NDA 1' }], people: [{ name: 'J. Guo', affiliation: 'Roche', email: null, paper: 'Nitroso impurities of sitagliptin', date: '2025-01-01', url: 'https://x/1' }] },
      { key: 'zydus', name: 'Zydus', latest: '2015-01-01', reasons: [{ kind: 'publication', label: 'p' }], people: [{ name: 'Old Author', affiliation: 'Zydus', email: null, paper: 'Old sitagliptin paper', date: '2015-01-01', url: 'https://x/2' }] },
      { key: 'merck', name: 'Merck', latest: null, reasons: [{ kind: 'fda_application', label: 'FDA NDA 2' }], people: [] },
    ] as any
    const result = await research('N-nitroso sitagliptin', contacts, async () => companies)
    expect(result.people.map(p => p.name)).toEqual(['Jia Guo', 'Old Author'])
    const jia = result.people[0]
    expect(jia.inContacts).toBe(true)
    expect(jia.paper?.url).toBe('https://x/1')
    expect(jia.why.join(' ')).toMatch(/lead on Sitagliptin \(HOT\)/)
    expect(jia.opener).toMatch(/^Hi Jia, I read your 2025 paper/)
    expect(result.companiesWithoutPeople).toEqual([{ name: 'Merck', why: 'FDA approval for Sitagliptin' }])
  })

  it('scores recent, specific papers at approval holders above old ones', () => {
    const q = parseQuery('N-nitroso sitagliptin')
    const found = fromPublic([
      { key: 'a', name: 'A', latest: null, reasons: [{ kind: 'fda_application', label: 'x' }], people: [{ name: 'New One', affiliation: '', email: 'n@a.com', paper: 'N-nitroso sitagliptin analysis', date: '2026-01-01', url: '' }] },
      { key: 'b', name: 'B', latest: null, reasons: [], people: [{ name: 'Old One', affiliation: '', email: null, paper: 'Sitagliptin degradants', date: '2012-01-01', url: '' }] },
    ] as any, q, NOW)
    const [top, bottom] = mergePeople([], found)
    expect(top.name).toBe('New One')
    expect(top.why).toContain('Paper mentions N-nitroso sitagliptin')
    expect(bottom.score).toBeLessThan(top.score)
    expect(fromContacts([], q)).toEqual([])
  })
})
