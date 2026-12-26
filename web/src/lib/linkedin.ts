// LinkedIn, the zero-cost way: LinkedIn's API doesn't let outside tools read
// profiles or send messages, so the dashboard opens the right LinkedIn page in
// your own logged-in browser and hands you a short note to paste. You decide
// whether and how to reach out.

const PROFILE = /^https?:\/\/([a-z]{2,3}\.)?(www\.)?linkedin\.com\/(in|pub)\/[^/?#]+/i

export const isLinkedInProfile = (url: unknown): url is string => typeof url === 'string' && PROFILE.test(url.trim())

/** Clean a pasted profile link to https://www.linkedin.com/in/<handle>; null when it isn't one. */
export function normalizeProfileUrl(url: string): string | null {
  const m = /linkedin\.com\/(in|pub)\/([^/?#\s]+)/i.exec(url.trim())
  return m ? `https://www.linkedin.com/${m[1].toLowerCase()}/${m[2]}` : null
}

const cleanName = (name: string) => name.replace(/,?\s*(ph\.?d\.?|m\.?sc\.?|mba|dr\.?)$/i, '').replace(/^(dr|mr|ms|mrs|prof)\.?\s+/i, '').trim()
const cleanCompany = (company: string) => company.replace(/\b(pvt|private|ltd|limited|inc|llc|gmbh|ag|corp|corporation|co|plc|usa|u\.s\.a)\b\.?/gi, '').replace(/[,.]+/g, ' ').replace(/\s+/g, ' ').trim()

/** The saved profile when there is one, otherwise a LinkedIn people search for name + company. */
export function linkedinLink(name: string, company?: string | null, profileUrl?: string | null): { url: string; kind: 'profile' | 'search' } {
  if (isLinkedInProfile(profileUrl)) return { url: profileUrl.trim(), kind: 'profile' }
  const keywords = [cleanName(name), cleanCompany(company || '')].filter(Boolean).join(' ')
  return { url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(keywords)}`, kind: 'search' }
}

/** A connection note that fits LinkedIn's 200-character limit for free accounts. */
export function connectionNote(p: { name: string; molecule?: string | null; paper?: string | null; company?: string | null }): string {
  const first = cleanName(p.name).split(/\s+/)[0] || 'there'
  const topic = p.molecule ? `${p.molecule} impurity` : 'impurity'
  const options = [
    p.paper ? `Hi ${first}, I read your work on ${p.paper}. I'm with SVAK; we make ${topic} reference standards. Would be glad to connect.` : '',
    `Hi ${first}, I'm with SVAK; we make ${topic} reference standards and do impurity profiling. Your work at ${cleanCompany(p.company || '') || 'your company'} looks relevant. Glad to connect.`,
    `Hi ${first}, I'm with SVAK; we make ${topic} reference standards. Glad to connect.`,
    `Hi ${first}, I work on impurity reference standards at SVAK. Glad to connect.`,
  ]
  return options.find(note => note && note.length <= 200) || options[options.length - 1]
}
