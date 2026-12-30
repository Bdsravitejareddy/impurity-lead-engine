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
    expect(short).toBe("Hi Jia,\nHope you're doing well.\nI read your work on nitrosamines in sitagliptin. I'm learning how teams source impurity standards for Sitagliptin. Open to connecting?\nThanks,")
    const long = connectionNote({ name: 'A B', molecule: 'X'.repeat(60), paper: 'Y'.repeat(150), company: 'Z'.repeat(80) })
    expect(long.length).toBeLessThanOrEqual(200)
    const msg = discoveryMessage({ name: 'Ray Kemper', title: 'Senior Director, Toxicology', company: 'Nuvalent Inc.', sender: 'Ravi' })
    expect(msg).toBe([
      'Hi Ray,', "Hope you're doing well.", '',
      "Thank you for connecting. I'm Ravi, and I'm building a product focused on impurity sourcing (R&D-backed). Given your role as Senior Director, Toxicology at Nuvalent Inc., I'm curious: when a new impurity needs qualifying, how does your team get enough well-characterised material to test?", '',
      "Would you be open to a quick 10–15 minute chat? I'd love your thoughts on what I'm building and to learn more about impurity qualification in toxicology.", '',
      'Let me know what time works for you. Looking forward to it.', '',
      'Thanks,', 'Ravi',
    ].join('\n'))
    // Their own paper comes first; no sender means no name.
    const paper = discoveryMessage({ name: 'Dr. Jia Guo', title: 'QC Manager', company: 'Roche', paper: 'nitrosamines in sitagliptin' })
    expect(paper).toMatch(/I came across your work on nitrosamines in sitagliptin, and I'm curious: when you need a standard that isn't in a pharmacopoeia/)
    expect(paper).toMatch(/Thank you for connecting\. I'm building a product/)
    expect(paper).toMatch(/\nThanks,$/)
    for (const text of [short, long, msg, paper]) expect(text).not.toMatch(/svak/i)
  })
})
