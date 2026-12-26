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

const HONORIFIC = /^(dr|mr|mrs|ms|miss|prof|professor|sir)\.?$/i
const DEGREE = /^(ph\.?\s?d\.?|d\.?\s?phil\.?|m\.?\s?sc\.?|b\.?\s?sc\.?|m\.?\s?s\.?|b\.?\s?s\.?|m\.?\s?d\.?|mba|m\.?\s?pharm\.?|b\.?\s?pharm\.?|pharm\.?\s?d\.?|r\.?\s?ph\.?|jr\.?|sr\.?|ii|iii|iv|frsc|cchem)$/i
const isInitial = (word: string) => /^\p{L}\.?$/u.test(word)

/** "Dr. Ian W. Ashworth, Ph.D." -> "Ian Ashworth": no honorifics, degrees or middle initials. */
const cleanName = (name: string) => {
  const segments = name.split(',').filter((seg, i) => i === 0 || !seg.trim().split(/\s+/).every(w => !w || DEGREE.test(w)))
  const words = segments.join(' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  while (words.length > 1 && HONORIFIC.test(words[0])) words.shift()
  while (words.length > 1 && DEGREE.test(words[words.length - 1])) words.pop()
  return words.filter((word, i) => i === 0 || i === words.length - 1 || !isInitial(word)).join(' ')
}

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '')
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
const ROLE_INBOX = new Set(['info', 'sales', 'qa', 'qc', 'admin', 'contact', 'contacts', 'office', 'hello', 'support', 'enquiry', 'enquiries', 'inquiry', 'inquiries', 'mail', 'email', 'service', 'services', 'help', 'hr', 'jobs', 'careers', 'marketing', 'export', 'exports', 'purchase', 'procurement', 'regulatory', 'quality', 'team', 'noreply', 'no', 'reply', 'webmaster', 'orders', 'business', 'bd', 'customer', 'customerservice', 'accounts', 'finance', 'rnd', 'rd', 'lab', 'labs', 'pharma'])

/** "A. Lux" + alberto.lux@… -> "Alberto Lux". Only when the display name is initials plus a
 *  surname and the email's local part holds a first name with the same initial and the same
 *  surname; otherwise the cleaned name unchanged. Role inboxes (info@, sales@…) never count. */
export function fullName(name: string, email?: string | null): string {
  const clean = cleanName(name)
  const words = clean.split(' ')
  if (words.length < 2 || !email || !email.includes('@')) return clean
  const initials = words.slice(0, -1)
  if (!initials.every(isInitial)) return clean
  const surname = words[words.length - 1]
  const local = email.split('@')[0].toLowerCase().replace(/\+.*$/, '')
  const parts = local.split(/[._-]+/).map(p => p.replace(/\d+/g, '')).filter(Boolean)
  if (parts.length < 2 || parts.some(p => ROLE_INBOX.has(p))) return clean
  const initial = fold(initials[0])
  const first = [parts[0], parts[parts.length - 1]]
  const last = [parts[parts.length - 1], parts[0]]
  for (let i = 0; i < 2; i++) {
    if (fold(last[i]) === fold(surname) && first[i].length >= 2 && fold(first[i]).startsWith(initial) && fold(first[i]) !== fold(surname)) return `${titleCase(first[i])} ${surname}`
  }
  return clean
}

// Legal forms, Drugs@FDA abbreviations and generic industry words. LinkedIn ANDs every
// keyword, so "HERITAGE PHARMS INC" finds nobody while "Heritage" does. Mirrors
// _GENERIC_COMPANY_WORDS in src/impurity_leads/molecule_discovery.py.
const GENERIC_COMPANY_WORDS = new Set([
  'pharmaceuticals', 'pharmaceutical', 'pharma', 'laboratories', 'laboratory', 'labs', 'lab', 'lifesciences',
  'life', 'sciences', 'science', 'private', 'pvt', 'nyrt', 'plc', 'limited', 'ltd', 'inc', 'co',
  'corp', 'corporation', 'company', 'group', 'holdings', 'the', 'and', 'of', 'gmbh', 'ag', 'sa',
  'kgaa', 'industries', 'healthcare', 'therapeutics', 'biosciences', 'llc', 'bv', 'nv', 'spa', 'srl',
  'usa', 'us', 'pharms', 'pharm', 'inds', 'hlthcare', 'intl', 'international', 'therap', 'generics',
  'incorporated', 'llp', 'lp', 'kg', 'se', 'kk', 'ab', 'dr',
])

/** The company's most distinctive word for a LinkedIn search ("Dr. Reddy's Laboratories Limited" -> "Reddy's"). */
export function companyKeyword(company?: string | null): string {
  const words = (company || '').replace(/\([^)]*\)/g, ' ').replace(/\./g, '').split(/[\s,&/+]+/).map(w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean)
  const key = (w: string) => w.toLowerCase().replace(/['’`]s$/, '')
  const kept = words.filter(w => !GENERIC_COMPANY_WORDS.has(key(w)))
  const pick = kept.find(w => key(w).length >= 3) || kept[0] || words[0] || ''
  return pick === pick.toUpperCase() && /\p{L}{2}/u.test(pick) ? pick.toLowerCase().replace(/(^|[-'’])(\p{L})/gu, (_, sep, c) => sep + c.toUpperCase()).replace(/(['’])S$/i, '$1s') : pick
}

/** Years after which a paper's affiliation is too old to search by: people move on
 *  (ALZA, from a 2004 paper, is long part of J&J), and LinkedIn ANDs every keyword. */
export const STALE_AFFILIATION_YEARS = 5

/** The saved profile when there is one, otherwise a LinkedIn people search for the person's
 *  name (expanded from their email when the name is only initials) + one company word.
 *  The company word is left out when it only comes from an old paper (knownSince). */
export function linkedinLink(name: string, company?: string | null, profileUrl?: string | null, email?: string | null, knownSince?: string | null, now = new Date()): { url: string; kind: 'profile' | 'search' } {
  if (isLinkedInProfile(profileUrl)) return { url: profileUrl.trim(), kind: 'profile' }
  const since = knownSince ? Number(String(knownSince).slice(0, 4)) : NaN
  const stale = Number.isFinite(since) && now.getFullYear() - since > STALE_AFFILIATION_YEARS
  const keywords = [fullName(name, email), stale ? '' : companyKeyword(company)].filter(Boolean).join(' ')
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
