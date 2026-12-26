import { describe, expect, it } from 'vitest'
import { profileCompleteness, sortContacts } from './contactSort'

const people = [
  { id: 'a', display_name: 'A. Lux', company: 'Heritage', quality: 40, role_fit_score: 30, contactability: 'ROLE_ONLY', linked_opportunities: 1 },
  { id: 'b', display_name: 'Gregory Ott', company: 'Teva', quality: 80, role_fit_score: 61, title: 'Sr. Director', profile_url: 'https://www.linkedin.com/in/g', contactability: 'PROFESSIONAL', linked_opportunities: 0 },
  { id: 'c', display_name: 'Zoe Stell', company: 'AstraZeneca', quality: null, role_fit_score: 70, email: 'z@az.com', contactability: 'VERIFIED_PUBLIC', linked_opportunities: 3 },
]
const ids = (rows: any[]) => rows.map(r => r.id).join('')

describe('sortContacts', () => {
  it('sorts numbers high to low, unscored last', () => {
    expect(ids(sortContacts(people, 'quality'))).toBe('bac')
    expect(ids(sortContacts(people, 'fit'))).toBe('cba')
    expect(ids(sortContacts(people, 'contactability'))).toBe('cba')
    expect(ids(sortContacts(people, 'opportunities'))).toBe('cab')
  })
  it('sorts text A to Z and reverses on request', () => {
    expect(ids(sortContacts(people, 'company'))).toBe('cab')
    expect(ids(sortContacts(people, 'name', true))).toBe('cba')
  })
  it('counts a complete profile', () => {
    expect(profileCompleteness(people[0])).toBe(0)
    expect(profileCompleteness(people[1])).toBe(3)
    expect(ids(sortContacts(people, 'complete'))).toBe('bca')
  })
})
