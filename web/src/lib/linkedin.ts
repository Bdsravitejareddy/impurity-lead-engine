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

/** House format for every outreach message: "Hi <first>," / "Hope you're doing well." … "Thanks,". */
export const LINKEDIN_MAX = 300
const wrap = (first: string, middle: string) => `Hi ${first},\nHope you're doing well.\n${middle}\nThanks,`

/** A connection note under LinkedIn's 200-character limit for free accounts.
 *  A conversation, not a pitch: it never names SVAK. */
export function connectionNote(p: { name: string; molecule?: string | null; paper?: string | null; company?: string | null }): string {
  const first = cleanName(p.name).split(/\s+/)[0] || 'there'
  const about = p.molecule ? `impurity standards for ${p.molecule}` : 'impurity standards'
  const options = [
    p.paper ? wrap(first, `I read your work on ${p.paper}. I'm learning how teams source ${about}. Open to connecting?`) : '',
    wrap(first, `I'm learning how teams like yours source ${about}. Open to connecting?`),
    wrap(first, `I'm learning how teams source impurity standards. Open to connecting?`),
  ]
  return options.find(note => note && note.length <= 200) || options[options.length - 1]
}

// What to be curious about, by the kind of role: the topic to learn about and one open question.
const ROLE_TOPICS: [RegExp, string, string][] = [
  [/toxicolog|safety assess|nonclinical|preclinical/i, 'impurity qualification in toxicology', 'when a new impurity needs qualifying, how does your team get enough well-characterised material to test?'],
  [/regulatory|\bcmc\b|\bra\b|dossier|submission/i, 'impurity control in regulatory filings', 'when a filing needs impurity data quickly, how does your team get the standards it needs?'],
  [/procure|sourcing|purchas|supply chain|buyer/i, 'how impurity standards get sourced', 'what usually slows down getting a new impurity standard: lead time, data or price?'],
  [/quality|\bqc\b|\bqa\b|analytical|\bard\b|method|laboratory|lab head/i, 'impurity analysis in QC', "when you need a standard that isn't in a pharmacopoeia, where does your team turn?"],
  [/process|chemist|synthesis|formulation|r&d|research|development|discovery/i, 'impurity profiling in development', 'when an unknown impurity shows up, how does your team get it identified and made?'],
]

/** The first message once they accept: thanks for connecting, who you are, one thing about
 *  them, a curious question, and a short call ask. Personal, not a pitch: it never names SVAK.
 *  sender: the first name to sign with (the signed-in team member). */
export function discoveryMessage(p: { name: string; title?: string | null; company?: string | null; molecule?: string | null; paper?: string | null; sender?: string | null }): string {
  const first = cleanName(p.name).split(/\s+/)[0] || 'there'
  const sender = (p.sender || '').trim()
  const role = String(p.title || '').trim()
  const match = ROLE_TOPICS.find(([re]) => re.test(role))
  const topic = match?.[1] || 'how teams handle impurity analysis'
  const question = match?.[2] || "where does your team get impurity standards today, and what's the hardest part?"
  const company = String(p.company || '').trim()
  const hook = p.paper ? `I came across your work on ${p.paper}, and I'm curious: ${question}`
    : role && role.length <= 70 && company ? `Given your role as ${role} at ${company}, I'm curious: ${question}`
    : p.molecule && company ? `I noticed ${company}'s work on ${p.molecule}, and I'm curious: ${question}`
    : `I'm curious: ${question}`
  return [
    `Hi ${first},`, "Hope you're doing well.", '',
    `Thank you for connecting. ${sender ? `I'm ${sender}, and I'm` : "I'm"} building a product focused on impurity sourcing (R&D-backed). ${hook.charAt(0).toUpperCase() + hook.slice(1)}`, '',
    `Would you be open to a quick 10–15 minute chat? I'd love your thoughts on what I'm building and to learn more about ${topic}.`, '',
    'Let me know what time works for you. Looking forward to it.', '',
    sender ? `Thanks,\n${sender}` : 'Thanks,',
  ].join('\n')
}
