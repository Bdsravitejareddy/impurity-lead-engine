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
