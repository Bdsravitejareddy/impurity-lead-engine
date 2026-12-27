import { describe, expect, it } from 'vitest'
import { connectionNote, discoveryMessage, isLinkedInProfile, linkedinLink, normalizeProfileUrl } from '../lib/linkedin'

describe('linkedin', () => {
  it('uses a saved profile, otherwise searches name + company', () => {
    expect(linkedinLink('Jia Guo', 'Roche', 'https://www.linkedin.com/in/jia-guo-123')).toEqual({ url: 'https://www.linkedin.com/in/jia-guo-123', kind: 'profile' })
    const s = linkedinLink('Dr. Benjamin Roembke, Ph.D.', 'Teva Pharmaceuticals USA, Inc.', 'https://orcid.org/0000')
    expect(s.kind).toBe('search')
    expect(decodeURIComponent(s.url)).toBe('https://www.linkedin.com/search/results/people/?keywords=Benjamin Roembke Teva')
  })

  it('recognises and cleans profile links', () => {
    expect(isLinkedInProfile('https://in.linkedin.com/in/someone')).toBe(true)
    expect(isLinkedInProfile('https://www.linkedin.com/company/svak')).toBe(false)
    expect(normalizeProfileUrl('linkedin.com/in/Some-One?utm=x')).toBe('https://www.linkedin.com/in/Some-One')
    expect(normalizeProfileUrl('https://example.com')).toBeNull()
  })

  it('writes no-pitch notes and questions that never name SVAK', () => {
    const short = connectionNote({ name: 'Jia Guo', molecule: 'Sitagliptin', paper: 'nitrosamines in sitagliptin', company: 'Roche' })
    expect(short).toBe("Hi Jia,\nHope you're doing well.\nI read your work on nitrosamines in sitagliptin. I'm learning how teams source impurity standards for Sitagliptin. Open to connecting?\nBest Regards,")
    const long = connectionNote({ name: 'A B', molecule: 'X'.repeat(60), paper: 'Y'.repeat(150), company: 'Z'.repeat(80) })
    expect(long.length).toBeLessThanOrEqual(200)
    const msg = discoveryMessage({ name: 'Dr. Jia Guo', molecule: 'Sitagliptin' })
    expect(msg).toMatch(/^Hi Jia,\nHope you're doing well\.\nThanks for connecting\./)
    expect(msg).toMatch(/Best Regards,$/)
    expect(msg).toMatch(/intermediates, building blocks/)
    for (const text of [short, long, msg]) expect(text).not.toMatch(/svak/i)
  })
})
