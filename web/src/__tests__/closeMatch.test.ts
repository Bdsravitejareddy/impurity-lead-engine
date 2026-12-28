import { describe, expect, it } from 'vitest'
import { closeMatches, closeScore, editDistance } from '../lib/closeMatch'
import { filterCompanyOpportunityGroups, groupCompanyOpportunities } from '../data/opportunityGroups'

const people = [
  { name: 'Isaac Ciechanover', company: 'Cytokinetics', title: 'EVP' },
  { name: 'Dana Kowalski', company: 'Acme Bio', title: 'Head of Quality' },
  { name: 'Sam Rivera', company: 'Sun Pharma', title: 'QC Manager' },
]
const text = (p: any) => `${p.name} ${p.company} ${p.title}`

describe('close-match search', () => {
  it('counts a swap as one edit', () => {
    expect(editDistance('issac', 'isaac')).toBe(1)
    expect(editDistance('kowalsky', 'kowalski')).toBe(1)
  })
  it('finds people despite typos', () => {
    expect(closeMatches(people, 'issac', text).map(p => p.name)).toEqual(['Isaac Ciechanover'])
    expect(closeMatches(people, 'ciechanovr', text).map(p => p.name)).toEqual(['Isaac Ciechanover'])
    expect(closeMatches(people, 'sun pharam', text).map(p => p.name)).toEqual(['Sam Rivera'])
    expect(closeMatches(people, 'dana kowalsky', text).map(p => p.name)).toEqual(['Dana Kowalski'])
  })
  it('does not match unrelated words or very short queries', () => {
    expect(closeMatches(people, 'zebra', text)).toEqual([])
    expect(closeMatches(people, 'xy', text)).toEqual([])
    expect(closeScore('isa', 'Isaac')).toBe(0)
    expect(closeScore('isx', 'Isaac')).toBeNull()
  })
  it('opportunities fall back to close matches', () => {
    const leads: any[] = [{ account: { company: 'Sun Pharma' }, opportunity: { molecule: 'Alogliptin', priority: 'HOT' }, contacts: [] }]
    const groups = groupCompanyOpportunities(leads)
    expect(filterCompanyOpportunityGroups(groups, { query: 'alogliptn' })).toHaveLength(0)
    expect(filterCompanyOpportunityGroups(groups, { query: 'alogliptn', close: true })).toHaveLength(1)
  })
})
