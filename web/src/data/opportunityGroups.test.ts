import { describe, expect, it } from 'vitest'
import { filterCompanyOpportunityGroups, groupCompanyOpportunities, isNewLead, newestLeads, moleculeEvidenceLabel } from './opportunityGroups'

const lead = (companyId: string, company: string, molecule: string, score: number, priority: string, signal = 'impurity') => ({
  id: `${companyId}-${molecule}`,
  account: { company, company_id: companyId, domain: `${companyId}.example` },
  opportunity: { molecule, score, priority, company_id: companyId, molecule_id: molecule.toLowerCase() },
  evidence: [{ url: `https://${companyId}.example/${molecule}`, date: '2026-09-10', signal_types: [signal] }],
  contacts: [],
})

describe('company opportunity read model', () => {
  it('renders one company group with all molecule children', () => {
    const groups = groupCompanyOpportunities([
      lead('jubilant', 'Jubilant Generics', 'Marbofloxacin', 82, 'HIGH'),
      lead('jubilant', 'Jubilant Generics', 'Eslicarbazepine', 91, 'HOT'),
      lead('jubilant', 'Jubilant Generics', 'Niacinamide', 64, 'REVIEW'),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ companyId: 'jubilant', moleculeCount: 3, maxScore: 91, priority: 'HOT' })
    expect(groups[0].opportunities.map((item) => item.opportunity.molecule)).toEqual(['Eslicarbazepine', 'Marbofloxacin', 'Niacinamide'])
  })

  it('never collapses different canonical company ids with similar names', () => {
    const groups = groupCompanyOpportunities([
      lead('a', 'Acme Pharma', 'Drug A', 80, 'HIGH'),
      lead('b', 'Acme Pharma', 'Drug B', 90, 'HOT'),
    ])
    expect(groups.map((group) => group.companyId)).toEqual(['b', 'a'])
  })

  it('retains a company when a child molecule matches search or filters', () => {
    const groups = groupCompanyOpportunities([
      lead('jubilant', 'Jubilant Generics', 'Marbofloxacin', 82, 'HIGH'),
      lead('jubilant', 'Jubilant Generics', 'Eslicarbazepine', 91, 'HOT'),
      lead('other', 'Other Pharma', 'Marbofloxacin', 95, 'HOT'),
    ])
    const filtered = filterCompanyOpportunityGroups(groups, { query: 'Eslicarbazepine', priority: 'HOT' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0].companyId).toBe('jubilant')
    expect(filtered[0].opportunities.map((item) => item.opportunity.molecule)).toEqual(['Eslicarbazepine'])
  })

  it('uses only explicitly linked child contacts for company readiness', () => {
    const first = lead('jubilant', 'Jubilant Generics', 'Marbofloxacin', 82, 'HIGH')
    first.contacts = [{ id: 'contact-1', name: 'A. Buyer', role_fit_score: 77 }]
    const groups = groupCompanyOpportunities([first, lead('jubilant', 'Jubilant Generics', 'Niacinamide', 64, 'REVIEW')])
    expect(groups[0].readiness).toBe('ready')
    expect(groups[0].topContact?.id).toBe('contact-1')
  })

  it('labels supported, partial, and unknown molecule intelligence conservatively', () => {
    expect(moleculeEvidenceLabel({ evidence_status: 'SUPPORTED' })).toBe('Evidence-backed summary')
    expect(moleculeEvidenceLabel({ evidence_status: 'PARTIAL' })).toContain('Partial summary')
    expect(moleculeEvidenceLabel({ evidence_status: 'UNKNOWN' })).toBe('Intelligence research pending')
  })
})

describe('new leads', () => {
  const NOW = Date.parse('2026-12-08T09:00:00Z')
  const dated = (company: string, molecule: string, firstQualified: string | null, score = 90) => ({
    account: { company, company_id: company.toLowerCase() },
    opportunity: { molecule, score, priority: 'HOT', company_id: company.toLowerCase(), first_qualified_at: firstQualified },
    evidence: [],
  })

  it('counts a lead as new by the date it first qualified', () => {
    expect(isNewLead(dated('A', 'x', '2026-12-02T08:00:00Z'), 7, NOW)).toBe(true)
    expect(isNewLead(dated('A', 'x', '2026-11-23T08:00:00Z'), 7, NOW)).toBe(false)
    expect(isNewLead(dated('A', 'x', '2026-11-23T08:00:00Z'), 30, NOW)).toBe(true)
    expect(isNewLead(dated('A', 'x', null), 30, NOW)).toBe(false)
  })

  it('lists the newest leads first and leaves undated ones last', () => {
    const ordered = newestLeads([dated('Old', 'x', '2026-11-01T00:00:00Z'), dated('Undated', 'y', null), dated('New', 'z', '2026-12-01T00:00:00Z')])
    expect(ordered.map(lead => lead.account.company)).toEqual(['New', 'Old', 'Undated'])
  })

  it('filters companies down to their new molecules', () => {
    const groups = groupCompanyOpportunities([dated('Zydus', 'Mirabegron', '2026-12-03T00:00:00Z'), dated('Zydus', 'Entecavir', '2026-11-01T00:00:00Z')])
    const filtered = filterCompanyOpportunityGroups(groups, { newWithin: 7, now: NOW })
    expect(filtered.map(group => group.opportunities.map(lead => lead.opportunity.molecule))).toEqual([['Mirabegron']])
  })
})

describe('market filter', () => {
  it('keeps only the chosen market, treating unknown as international', () => {
    const lead = (company: string, region?: string) => ({ account: { company, company_id: company, region }, opportunity: { priority: 'HIGH', molecule: 'X' }, contacts: [] } as any)
    const groups = groupCompanyOpportunities([lead('Sun', 'DOMESTIC'), lead('Viatris', 'INTERNATIONAL'), lead('Old')])
    expect(filterCompanyOpportunityGroups(groups, { region: 'INTERNATIONAL' }).map((g) => g.company?.company)).toEqual(['Viatris', 'Old'])
    expect(filterCompanyOpportunityGroups(groups, { region: 'DOMESTIC' }).map((g) => g.company?.company)).toEqual(['Sun'])
  })
})
