import { describe, expect, it } from 'vitest'
import { dedupeOpportunities } from '../data/supabaseAdapter'
import { isOffTarget, rankContactsForOpportunity } from '../data/integrity'

describe('lead quality', () => {
  it('keeps one lead per company and molecule after merges, the highest score, with every id', () => {
    const rows = dedupeOpportunities([
      { id: 'a', company_id: 'zydus', molecule_id: 'm1', score: 82 },
      { id: 'b', company_id: 'zydus', molecule_id: 'm1', score: 100 },
      { id: 'c', company_id: 'zydus', molecule_id: 'm2', score: 70 },
    ])
    expect(rows.map(r => [r.id, r.merged_ids])).toEqual([['b', ['a', 'b']], ['c', ['c']]])
  })

  it('separates roles we sell to from ones we do not', () => {
    for (const title of ['Chief Financial Officer', 'President and CEO', 'Vice President of Sales', 'Chief Legal Officer',
      'Vice President of Human Resources', 'Marketing Director', 'Director, Business Development', 'Chief Digital and Technology Officer'])
      expect(isOffTarget({ title })).toBe(true)
    for (const title of ['Head of Quality Control', 'Principal Scientist, Process Chemistry', 'Chief Scientific Officer',
      'Vice President, Regulatory Affairs CMC', 'President, R&D', 'Analytical Development Manager', undefined])
      expect(isOffTarget({ title })).toBe(false)
  })

  it('ranks buyers ahead of off-target people', () => {
    const ranked = rankContactsForOpportunity([{ name: 'cfo', title: 'CFO', quality: 99 }, { name: 'qc', title: 'QC Manager', quality: 10 }])
    expect(ranked.map(c => c.name)).toEqual(['qc', 'cfo'])
  })
})

describe('links, filters and LinkedIn length', () => {
  it('turns openFDA application links into the Drugs@FDA page and leaves others', async () => {
    const { sourceLink } = await import('../lib/sourceLink')
    expect(sourceLink('https://api.fda.gov/drug/drugsfda.json?search=application_number:ANDA218405'))
      .toBe('https://www.accessdata.fda.gov/scripts/cder/daf/index.cfm?event=overview.process&ApplNo=218405')
    expect(sourceLink('https://api.fda.gov/drug/drugsfda.json?search=application_number:NDA21436')).toMatch(/ApplNo=021436$/)
    expect(sourceLink('https://clinicaltrials.gov/study/NCT1')).toBe('https://clinicaltrials.gov/study/NCT1')
  })

  it('keeps connection notes within 300 characters and messages short', async () => {
    const { discoveryMessage, connectionNote } = await import('../lib/linkedin')
    for (const molecule of [null, 'Metformin hydrochloride', 'Sitagliptin and metformin hydrochloride extended-release tablets for oral use']) {
      const m = discoveryMessage({ name: 'Devesh Bhardwaj', molecule, company: 'Mankind Pharma', title: 'Head of Analytical Research and Development', sender: 'Ravi' })
      expect(m.length).toBeLessThanOrEqual(1000)
      expect(m.split(/\s+/).length).toBeLessThanOrEqual(150)
    }
    expect(connectionNote({ name: 'Devesh Bhardwaj', molecule: 'metformin' }).length).toBeLessThanOrEqual(300)
  })

  it('scores a filtered company card from the leads still shown', async () => {
    const { groupCompanyOpportunities, filterCompanyOpportunityGroups } = await import('../data/opportunityGroups')
    const lead = (molecule: string, score: number, contacts: any[] = []) => ({ account: { company_id: 'mk', company: 'Mankind' }, opportunity: { molecule, score, priority: 'REVIEW' }, contacts, evidence: [] })
    const groups = groupCompanyOpportunities([lead('Sitagliptin', 60), lead('Metformin', 58)])
    const [shown] = filterCompanyOpportunityGroups(groups, { query: 'metformin' })
    expect(shown.maxScore).toBe(58)
    expect(shown.moleculeCount).toBe(1)
    expect(filterCompanyOpportunityGroups(groups, {})[0].maxScore).toBe(60)
  })
})
