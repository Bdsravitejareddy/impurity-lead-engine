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

/** A connection note under LinkedIn's 200-character limit for free accounts.
 *  A conversation, not a pitch: it never names SVAK. */
export function connectionNote(p: { name: string; molecule?: string | null; paper?: string | null; company?: string | null }): string {
  const first = cleanName(p.name).split(/\s+/)[0] || 'there'
  const about = p.molecule ? `impurity standards for ${p.molecule}` : 'impurity standards'
  const options = [
    p.paper ? `Hi ${first}, I read your work on ${p.paper}. I'm learning how analytical teams source ${about}. Would value your view. Open to connecting?` : '',
    `Hi ${first}, I'm learning how teams like yours source ${about} and intermediates. Would value your perspective. Open to connecting?`,
    `Hi ${first}, I'm learning how analytical teams source impurity standards. Would value your view. Open to connecting?`,
  ]
  return options.find(note => note && note.length <= 200) || options[options.length - 1]
}

/** The first message once they accept: open questions about how they source
 *  standards and the materials around them. No pitch and no company name. */
export function discoveryMessage(p: { name: string; molecule?: string | null }): string {
  const first = cleanName(p.name).split(/\s+/)[0] || 'there'
  const on = p.molecule ? ` on ${p.molecule}` : ''
  return [
    `Thanks for connecting, ${first}. I'm trying to understand how teams handle impurity work${on}. Three quick questions, whenever you have a minute:`,
    '',
    '1. Where do you usually get impurity reference standards: pharmacopeia (USP/EP), catalogue suppliers, custom synthesis, or made in-house?',
    '2. And the intermediates, building blocks and other materials that go with them?',
    '3. What is the most frustrating part: lead times, characterisation data, price, or something else?',
    '',
    "No pitch, I'm just learning. Happy to share what I hear from others if it's useful.",
  ].join('\n')
}
