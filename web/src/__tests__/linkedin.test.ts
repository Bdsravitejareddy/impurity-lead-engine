import { describe, expect, it } from 'vitest'
import { connectionNote, isLinkedInProfile, linkedinLink, normalizeProfileUrl } from '../lib/linkedin'

describe('linkedin', () => {
  it('uses a saved profile, otherwise searches name + company', () => {
    expect(linkedinLink('Jia Guo', 'Roche', 'https://www.linkedin.com/in/jia-guo-123')).toEqual({ url: 'https://www.linkedin.com/in/jia-guo-123', kind: 'profile' })
    const s = linkedinLink('Dr. Benjamin Roembke, Ph.D.', 'Teva Pharmaceuticals USA, Inc.', 'https://orcid.org/0000')
    expect(s.kind).toBe('search')
    expect(decodeURIComponent(s.url)).toBe('https://www.linkedin.com/search/results/people/?keywords=Benjamin Roembke Teva Pharmaceuticals')
  })

  it('recognises and cleans profile links', () => {
    expect(isLinkedInProfile('https://in.linkedin.com/in/someone')).toBe(true)
    expect(isLinkedInProfile('https://www.linkedin.com/company/svak')).toBe(false)
    expect(normalizeProfileUrl('linkedin.com/in/Some-One?utm=x')).toBe('https://www.linkedin.com/in/Some-One')
    expect(normalizeProfileUrl('https://example.com')).toBeNull()
  })

  it('keeps connection notes within 200 characters', () => {
    const short = connectionNote({ name: 'Jia Guo', molecule: 'Sitagliptin', paper: 'nitrosamines in sitagliptin', company: 'Roche' })
    expect(short).toBe("Hi Jia, I read your work on nitrosamines in sitagliptin. I'm with SVAK; we make Sitagliptin impurity reference standards. Would be glad to connect.")
    const long = connectionNote({ name: 'A B', molecule: 'X'.repeat(60), paper: 'Y'.repeat(150), company: 'Z'.repeat(80) })
    expect(long.length).toBeLessThanOrEqual(200)
  })
})
