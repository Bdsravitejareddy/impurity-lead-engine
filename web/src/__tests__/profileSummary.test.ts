import { describe, expect, it } from 'vitest'
import { summarizeProfile } from '../lib/profileSummary'

describe('summarizeProfile', () => {
  it('combines role, expertise and demonstrated work', () => {
    const line = summarizeProfile({
      title: 'Head of Analytical R&D, Formulations', company: 'Lupin',
      intelligence: { works: [
        { work_type: 'PUBLICATION', title: 'Nitrosamine impurities in sitagliptin', work_date: '2024-05-01', molecules: ['Sitagliptin'] },
        { work_type: 'PUBLICATION', title: 'Forced degradation of sitagliptin', work_date: '2022-01-01', molecules: ['Sitagliptin'] },
        { work_type: 'PATENT', title: 'Process for purification' },
      ] },
      evidence: [{ source_type: 'company_press' }],
    })
    expect(line).toBe('Head of Analytical R&D at Lupin · sitagliptin, nitrosamines, degradation studies · 2 papers (latest 2024), named on 1 patent')
  })

  it('mentions outreach behaviour and says when nothing is published', () => {
    expect(summarizeProfile({ title: 'Purchase Manager', outreach: { responses: 1 } }, 'Cipla')).toBe('Purchase Manager at Cipla · sourcing · Has replied to us')
    expect(summarizeProfile({ name: 'X' }, 'Cipla')).toBe('Works at Cipla · No published work found yet')
  })
})
