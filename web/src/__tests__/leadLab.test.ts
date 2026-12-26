import { describe, expect, it } from 'vitest'
import { INGREDIENTS, countFor, firstNameOf, greeting, mix, mixColor } from '../lib/leadLab'

const lead = (id: string, types: string[], score: number, email = false) => ({
  id, opportunity: { score }, evidence: [{ signal_types: types, url: '' }], contacts: email ? [{ name: 'A', email: 'a@x.com' }] : [],
})
const leads = [
  lead('a', ['regulatory_application', 'nitrosamine_ndsri'], 70, true),
  lead('b', ['regulatory_application'], 90),
  lead('c', ['phase_iii', 'degradation_product'], 60, true),
]

describe('lead lab', () => {
  it('counts leads per tube and keeps only leads with every poured ingredient', () => {
    const fda = INGREDIENTS.find(i => i.id === 'fda')!
    expect(countFor(leads, fda)).toBe(2)
    expect(mix(leads, ['fda']).map(l => l.id)).toEqual(['b', 'a'])
    expect(mix(leads, ['fda', 'impurity', 'people']).map(l => l.id)).toEqual(['a'])
    expect(mix(leads, [])).toEqual([])
  })

  it('mixes liquid colours by averaging them', () => {
    expect(mixColor([])).toBe('#E9E5F3')
    expect(mixColor(['fda'])).toBe('#e0602c')
    expect(mixColor(['fda', 'impurity'])).toBe('#a77f34')
  })

  it('greets by time of day and by first name', () => {
    expect(greeting(new Date('2026-12-26T09:00:00'))).toBe('Good morning')
    expect(greeting(new Date('2026-12-26T19:00:00'))).toBe('Good evening')
    expect(firstNameOf({ user_metadata: { full_name: 'Ravi Teja Reddy' } })).toBe('Ravi')
    expect(firstNameOf({ email: 'ravi.teja@example.com' })).toBe('Ravi')
    expect(firstNameOf({ email: 'guest@svak-intelligence.pages.dev' })).toBe('')
  })
})
