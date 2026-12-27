import { extractProfessionalProfile, type ProfileExtraction, type ProfilePosition } from '../data/contactIntelligence'
// Turns a LinkedIn profile page copied with Cmd+A, Cmd+C into clean profile text,
// and decides whether the clipboard holds a profile for a given person.

const NAV = new Set(['skip to main content', 'home', 'my network', 'jobs', 'messaging', 'notifications', 'me', 'for business',
  'try premium for free', 'contact info', 'message', 'more', 'follow', 'connect', 'open to', 'add profile section', 'enhance profile', 'resources'])
const TAIL = /^(people also viewed|people you may know|you might like|more profiles for you|explore premium profiles|interests|recommendations|causes|languages)$/i
const SECTIONS = /^(about|activity|experience|education|licenses & certifications|skills|publications|patents|projects|honors & awards|volunteering|courses)$/i
const EMPLOYMENT = /\s·\s(full-time|part-time|contract|self-employed|freelance|internship|apprenticeship|seasonal|permanent)$/i
const NOISE = /^(\d[\d,]* (followers|connections)|\d+\+ connections|show all.*|see all.*|…see more|see more|he\/him|she\/her|they\/them|· \d(st|nd|rd))$/i

const clean = (s: string) => s.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
const words = (name: string) => clean(name).toLowerCase().replace(/^(dr|mr|ms|mrs|prof)\.?\s+/, '').split(' ').filter(w => w.length > 1)

/** Is this clipboard text a copied LinkedIn profile page for this person? */
export function looksLikeProfileFor(text: string, name: string): 'MATCH' | 'OTHER_PERSON' | 'NOT_PROFILE' {
  const t = String(text || '')
  if (t.length < 200 || !/(^|\n)\s*(Experience|Education)\s*(\r?\n|$)/i.test(t)) return 'NOT_PROFILE'
  const top = t.slice(0, 6000).toLowerCase()
  const parts = words(name)
  if (!parts.length) return 'OTHER_PERSON'
  const first = parts[0], last = parts[parts.length - 1]
  return top.includes(first) && top.includes(last) ? 'MATCH' : 'OTHER_PERSON'
}

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
const DATES = new RegExp(`^(?:${MONTH}\\s+)?\\d{4}\\s*[-–]\\s*(?:present|(?:${MONTH}\\s+)?\\d{4})`, 'i')
const TENURE = /^(?:(?:full-time|part-time|contract|self-employed|freelance|internship|permanent)\s·\s)?\d+\s(?:yrs?|mos?)(?:\s\d+\smos?)?$/i

type Role = { title: string; company: string; dates: string; place: string }

/** LinkedIn's experience list as roles. A company line carries "· Full-time" etc.;
 *  several roles at one company sit under a company line followed by a tenure ("8 yrs"). */
function experienceRoles(lines: string[]): Role[] {
  const roles: Role[] = []
  let group = '', buf: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (TENURE.test(line)) { group = buf.length ? buf[buf.length - 1].replace(EMPLOYMENT, '') : group; buf = []; continue }
    if (!DATES.test(line)) { buf.push(line); continue }
    const prev = buf[buf.length - 1] || '', prev2 = buf[buf.length - 2] || ''
    let role: Role
    if (EMPLOYMENT.test(prev)) { role = { title: prev2, company: prev.replace(EMPLOYMENT, ''), dates: line, place: '' }; group = '' }
    else if (group) role = { title: prev, company: group, dates: line, place: '' }
    else role = { title: prev2, company: prev, dates: line, place: '' }
    const next = lines[i + 1] || ''
    if (next && !DATES.test(next) && /,|remote|on-site|hybrid/i.test(next) && next.length < 60 && !DATES.test(lines[i + 3] || '') ) { role.place = next.replace(/\s·\s(remote|on-site|hybrid)$/i, ''); i++ }
    if (role.title) roles.push(role)
    buf = []
  }
  return roles
}

/** Clean LinkedIn page text: no menus, no repeated lines, no sidebar, name first,
 *  and each role written as Company / Title / Dates so the profile parser reads it right. */
export function cleanLinkedInCopy(text: string, name = ''): string {
  const lines = String(text || '').split(/\r?\n/).map(clean).filter(Boolean)
  const kept: string[] = []
  for (const line of lines) {
    if (kept.length && kept[kept.length - 1] === line) continue      // LinkedIn repeats each line for screen readers
    if (TAIL.test(line) && kept.some(l => /^experience$/i.test(l))) break
    if (NAV.has(line.toLowerCase()) || NOISE.test(line)) continue
    kept.push(line)
  }
  const parts = words(name)
  const at = parts.length ? kept.findIndex(l => parts.every(w => l.toLowerCase().includes(w))) : -1
  const body = at > 0 ? kept.slice(at) : kept
  const start = body.findIndex(l => /^experience$/i.test(l))
  if (start < 0) return body.join('\n')
  let end = body.findIndex((l, j) => j > start && SECTIONS.test(l))
  if (end < 0) end = body.length
  const roles = experienceRoles(body.slice(start + 1, end))
  const blocks = roles.map(r => [r.company, r.title, r.dates.replace(/\s·\s.*$/, ''), r.place].filter(Boolean).join('\n'))
  return [...body.slice(0, start + 1), '', blocks.join('\n\n'), '', ...body.slice(end)].join('\n')
}

/** The profile from a copied LinkedIn page: the general parser for about, education,
 *  skills and the rest, with roles read straight from LinkedIn's layout. */
export function profileFromClipboard(text: string, name: string): ProfileExtraction {
  const cleaned = cleanLinkedInCopy(text, name)
  const base = extractProfessionalProfile(cleaned, name)
  const lines = cleaned.split('\n')
  const start = lines.findIndex(l => /^experience$/i.test(l))
  let end = lines.findIndex((l, j) => j > start && SECTIONS.test(l))
  if (end < 0) end = lines.length
  const roles = start < 0 ? [] : lines.slice(start + 1, end).join('\n').split(/\n\s*\n/).map(b => b.split('\n').filter(Boolean)).filter(b => b.length >= 3)
  if (!roles.length) return base
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const iso = (d: string) => { const m = /^([a-z]{3})[a-z]*\s+(\d{4})$/i.exec(d.trim()); return m && MONTHS.includes(m[1].toLowerCase()) ? `${m[2]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}` : d.trim() }
  const split = (d: string) => { const [a, b = ''] = d.split(/\s*[-–]\s*/); return { start_date: iso(a), end_date: /present/i.test(b) ? '' : iso(b) } }
  const positions: ProfilePosition[] = roles.map(([company, title, dates, place]) => ({ title, company_name: company, ...split(dates), location: place || undefined, attribution: 'PERSON_DIRECT' as const, confidence: 0.9 }))
  const current = positions.find(p => !p.end_date) || positions[0]
  const headline = lines[1] && !SECTIONS.test(lines[1]) ? lines[1] : base.headline
  const claims = [
    `Current title: ${current.title}`, `Current company: ${current.company_name}`,
    ...base.claims.filter(c => !/^Current (title|company):/i.test(c)),
  ]
  return { ...base, claims, headline, currentTitle: current.title, currentCompany: current.company_name, positions }
}
