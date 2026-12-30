import { extractProfessionalProfile, type ProfileEducation, type ProfileExtraction, type ProfilePosition } from '../data/contactIntelligence'
// Turns a LinkedIn profile page copied with Cmd+A, Cmd+C into clean profile text,
// and decides whether the clipboard holds a profile for a given person.

const NAV = new Set(['skip to main content', 'home', 'my network', 'jobs', 'messaging', 'notifications', 'me', 'for business',
  'try premium for free', 'contact info', 'message', 'more', 'follow', 'connect', 'open to', 'add profile section', 'enhance profile', 'resources'])
const TAIL = /^(people also viewed|people you may know|you might like|more profiles for you|explore premium profiles|interests|recommendations|causes|languages)$/i
// LinkedIn's sidebar blocks (other people), skipped until the next profile section.
const SIDEBAR = /^(people similar to .*|people also viewed|people you may know|more profiles for you|connect with more people|following|interests)$/i
// LinkedIn's footer and messaging overlay: everything after is not the profile (and may hold your own name).
const FOOTER = /^(linkedin corporation ©.*|explore premium profiles|you might like|pages for you|accessibility|talent solutions|community guidelines|you are on the messaging overlay.*|compose message)$/i
// Signs that a text is a copied LinkedIn page rather than a paragraph.
const PAGE = /(^|\n)\s*(\d+ notifications|contact info|\d[\d,]*\+? connections|connections|view [^\n]{1,60}[’']s profile|[^\n]{1,60} reposted this|linkedin corporation ©[^\n]*)\s*(\n|$)/i
const SECTIONS = /^(about|activity|featured|experience|education|licenses & certifications|skills|publications|patents|projects|honors & awards|volunteering|courses|top skills)$/i
const DROPPED = /^(activity|featured)$/i   // posts, comments and reposts are not the person's work
const EMPLOYMENT = /\s·\s(full-time|part-time|contract|self-employed|freelance|internship|apprenticeship|seasonal|permanent)$/i
const NOISE = /^(-{2,}|[*•·\-]|status is online|navigating to .*|show all.*|.+ commented on .+|.+ (?:liked|reposted|celebrated) .+|\d+ reactions?\d*|view profile|·|· \d(?:st|nd|rd|th)\+?|•? ?\d(?:st|nd|rd|th)\+?|.+ logo|.+ and \d+ other mutual connections?|\d+ mutual connections?|full-time|part-time|contract|self-employed|freelance|internship|apprenticeship|seasonal|permanent|\d[\d,]* (followers|connections)|\d+\+ connections|show all.*|see all.*|…see more|see more|he\/him|she\/her|they\/them|· \d(st|nd|rd))$/i

// One line of copied text: markdown links (some browsers copy them) and list bullets removed,
// LinkedIn's counted headings ("Education (4)") reduced to the heading.
const clean = (s: string) => s.replace(/\u00a0/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*[*•]\s+/, '').replace(/\s+/g, ' ').trim()
  .replace(/^(Experience|Education|Skills|Licenses & certifications|Projects|Publications|Patents|Volunteering|Honors & awards|Courses|Languages) \(\d+\)$/, '$1')
const words = (name: string) => clean(name).toLowerCase().replace(/^(dr|mr|ms|mrs|prof)\.?\s+/, '').split(' ').filter(w => w.length > 1)

/** Is this clipboard text a copied LinkedIn profile page for this person? */
export function isLinkedInPage(text: string): boolean { return PAGE.test(String(text || '')) }

export function looksLikeProfileFor(text: string, name: string): 'MATCH' | 'OTHER_PERSON' | 'NOT_PROFILE' | 'NO_SECTIONS' {
  const t = String(text || '')
  if (t.length < 200) return 'NOT_PROFILE'
  if (!/(^|\n)\s*(Experience|Education)\s*(\r?\n|$)/.test(t) || !(isLinkedInPage(t) || t.split(/\r?\n/).some(l => DATES.test(clean(l))))) return isLinkedInPage(t) ? 'NO_SECTIONS' : 'NOT_PROFILE'
  const top = t.slice(0, 6000).toLowerCase()
  const parts = words(name)
  if (!parts.length) return 'OTHER_PERSON'
  const first = parts[0], last = parts[parts.length - 1]
  // LinkedIn shows people outside your network as "First L." (e.g. "Isaac C.").
  const short = new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+${last[0]}\\.`, 'i')
  return top.includes(first) && (top.includes(last) || short.test(top)) ? 'MATCH' : 'OTHER_PERSON'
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
    if (next && !DATES.test(next) && /,|remote|on-site|hybrid/i.test(next) && next.length < 60 && !DATES.test(lines[i + 3] || '') && !TENURE.test(lines[i + 2] || '')) { role.place = next.replace(/\s·\s(remote|on-site|hybrid)$/i, ''); i++ }
    if (role.title) roles.push(role)
    buf = []
  }
  return roles
}

/** Clean LinkedIn page text: no menus, no repeated lines, no sidebar, name first,
 *  and each role written as Company / Title / Dates so the profile parser reads it right. */
export function cleanLinkedInCopy(text: string, name = ''): string {
  const all = String(text || '').split(/\r?\n/).map(clean).filter(Boolean)
  const parts = words(name)
  const short = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : ''
  const isName = (l: string) => parts.length > 0 && (parts.every(w => l.toLowerCase().includes(w)) || (Boolean(short) && l.toLowerCase().startsWith(short)))
  // Start at their name: the messaging overlay or footer links can come first in the copy,
  // and reading stops at the footer, so starting earlier would keep nothing.
  const first = all.findIndex(isName)
  const lines = first > 0 ? all.slice(first) : all
  const kept: string[] = []
  let dropping = false
  for (const line of lines) {
    if (kept.length && kept[kept.length - 1] === line) continue      // LinkedIn repeats each line for screen readers
    if (FOOTER.test(line) && kept.length) break
    if (TAIL.test(line) && kept.some(l => /^experience$/i.test(l))) break
    if (SECTIONS.test(line)) dropping = DROPPED.test(line)
    else if (SIDEBAR.test(line)) dropping = true
    if (dropping) continue
    if (NAV.has(line.toLowerCase()) || NOISE.test(line)) continue
    kept.push(line)
  }
  const at = parts.length ? kept.findIndex(l => parts.every(w => l.toLowerCase().includes(w)) || (short && l.toLowerCase() === short)) : -1
  const body = at > 0 ? kept.slice(at) : kept
  const start = body.findIndex(l => /^experience$/i.test(l))
  if (start < 0) return body.join('\n')
  let end = body.findIndex((l, j) => j > start && SECTIONS.test(l))
  if (end < 0) end = body.length
  // LinkedIn can list the same role twice (screen-reader copies, "Show all" pages): keep each once.
  const seenRoles = new Set<string>()
  const roles = experienceRoles(body.slice(start + 1, end)).filter(r => { const k = [r.title, r.company, r.dates.replace(/\s·\s.*$/, '')].join('|').toLowerCase(); if (seenRoles.has(k)) return false; seenRoles.add(k); return true })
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
  const education = educationEntries(lines)
  // About only from LinkedIn's About section (the general parser may take the header lines instead).
  const at = lines.findIndex(l => /^about$/i.test(l))
  let atEnd = at < 0 ? -1 : lines.findIndex((l, j) => j > at && SECTIONS.test(l))
  if (at >= 0 && atEnd < 0) atEnd = lines.length
  const about = at < 0 ? '' : lines.slice(at + 1, atEnd).filter(l => !/^(…see more|see more)$/i.test(l)).join('\n\n')
  const cleanBase = { ...base, about, claims: base.claims.filter(c => about || !/^Professional summary:/i.test(c)),
    works: (base.works || []).filter(w => w.work_type !== 'PROFESSIONAL_ACTIVITY'), ...(education.length ? { education } : {}) }
  // Rapport notes (comments, follows, volunteering, languages, recommendations) are kept as their own claims.
  const rapport = linkedinRapport(text, name)
  if (rapport.length) cleanBase.claims = [...cleanBase.claims, ...rapport]
  if (!roles.length) return cleanBase
  const iso = isoDate
  const split = (d: string) => { const [a, b = ''] = d.split(/\s*[-–]\s*/); return { start_date: iso(a), end_date: /present/i.test(b) ? '' : iso(b) } }
  const positions: ProfilePosition[] = roles.map(([company, title, dates, place]) => ({ title, company_name: company, ...split(dates), location: place || undefined, attribution: 'PERSON_DIRECT' as const, confidence: 0.9 }))
  const current = positions.find(p => !p.end_date) || positions[0]
  const headline = start > 1 && lines[1] && !SECTIONS.test(lines[1]) ? lines[1] : base.headline
  const claims = [
    `Current title: ${current.title}`, `Current company: ${current.company_name}`,
    ...cleanBase.claims.filter(c => !/^Current (title|company):/i.test(c)),
  ]
  return { ...cleanBase, claims, headline, currentTitle: current.title, currentCompany: current.company_name, positions }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const isoDate = (d: string) => { const m = /^([a-z]{3})[a-z]*\s+(\d{4})$/i.exec(d.trim()); return m && MONTHS.includes(m[1].toLowerCase()) ? `${m[2]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}` : d.trim() }

/** LinkedIn's education list: School / Degree, Field / Dates, then grade or activities. */
function educationEntries(lines: string[]): ProfileEducation[] {
  const start = lines.findIndex(l => /^education$/i.test(l))
  if (start < 0) return []
  let end = lines.findIndex((l, j) => j > start && SECTIONS.test(l))
  if (end < 0) end = lines.length
  const out: ProfileEducation[] = []
  let buf: string[] = []
  for (const line of lines.slice(start + 1, end)) {
    if (!DATES.test(line) && !/^\d{4}$/.test(line)) { buf.push(line); continue }
    const [a, b = ''] = line.replace(/\s·\s.*$/, '').split(/\s*[-–]\s*/)
    const school = buf.length >= 2 ? buf[buf.length - 2] : buf[0]
    const degreeLine = buf.length >= 2 ? buf[buf.length - 1] : ''
    if (school) {
      const [degree, ...field] = degreeLine.split(/,\s*/)
      out.push({ institution: school, degree: degree || undefined, field: field.join(', ') || undefined, start_date: isoDate(b ? a : ''), end_date: isoDate(b || a), confidence: 0.85 })
    }
    buf = []
  }
  if (!out.length && buf.length) { const [degree, ...field] = (buf[1] || '').split(/,\s*/); out.push({ institution: buf[0], degree: degree || undefined, field: field.join(', ') || undefined, confidence: 0.8 }) }
  return out
}

/** What a pasted piece of a profile is: a whole page, some sections, or just the About text. */
export function pastedPart(text: string, name: string): 'PROFILE' | 'SECTIONS' | 'ABOUT' | 'ACTIVITY' | 'OTHER_PERSON' | 'NOT_PROFILE' | 'NO_SECTIONS' {
  const verdict = looksLikeProfileFor(text, name)
  if (verdict === 'MATCH') return 'PROFILE'
  if (isActivityPage(text, name)) return 'ACTIVITY'
  if (verdict === 'NO_SECTIONS') return 'NO_SECTIONS'
  const fullPage = isLinkedInPage(text)
  if (verdict === 'OTHER_PERSON') return fullPage ? 'OTHER_PERSON' : 'SECTIONS'
  if (fullPage) return 'NOT_PROFILE'   // a page is never taken as About text
  const prose = clean(text)
  if (prose.length >= 80 && prose.split(' ').length >= 15) return 'ABOUT'
  return 'NOT_PROFILE'
}

/** A profile holding only the pasted About text. */
export function aboutOnly(text: string): ProfileExtraction {
  const about = String(text || '').split(/\r?\n/).map(clean).filter(Boolean).filter(l => !/^(about|…see more|see more)$/i.test(l)).join('\n\n')
  return { claims: [`Professional summary: ${about.slice(0, 600)}`], about, currentTitle: '', headline: '', currentCompany: '', location: '', skills: [], certifications: [], activities: [], positions: [], education: [], themes: [], keywords: [], works: [] }
}

// ---------- Bios from company websites (and LinkedIn About text) ----------

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const DEGREE = String.raw`(?:B\.?\s?A\.?|B\.?\s?S\.?c?\.?|A\.?B\.?|M\.?\s?A\.?|M\.?\s?S\.?c?\.?|M\.?\s?D\.?|Ph\.?\s?D\.?|D\.?\s?Phil\.?|M\.?\s?B\.?\s?A\.?|J\.?\s?D\.?|Pharm\.?\s?D\.?|M\.?\s?Pharm\.?|B\.?\s?Pharm\.?|M\.?\s?Tech\.?|B\.?\s?Tech\.?|(?:Master|Bachelor|Doctor)(?:'s)?(?: of [A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+){0,2})?|doctorate|master's degree|bachelor's degree)`
const SCHOOL = String.raw`((?:[A-Z][\w.&'’\-]*\s)*(?:University|College|School|Institute|Universität|Universidad|Polytechnic|IIT|ETH)(?:\s(?:of|for|in)\s[A-Z][\w.\-]*(?:\s[A-Z][\w.\-]*){0,3})?)`
const EDU = new RegExp(String.raw`\b(${DEGREE})(?:\s+(?:degree\s+)?in\s+([A-Z][A-Za-z&\- ]+?))?,?\s+(?:from|at)\s+(?:the\s+)?${SCHOOL}`, 'g')
const ORG = String.raw`([A-Z][\w&.’'\-]*(?:\s(?:&\s)?[A-Z][\w&.’'\-]*){0,5})`
const ROLE_AT = new RegExp(String.raw`\b(?:was|is|as|served as|worked as|became|and|,)\s+(?:a|an|the)\s+((?:[A-Z]?[a-z]+|[A-Z][A-Za-z&]+)(?:\s(?:[A-Z]?[a-z]+|[A-Z][A-Za-z&]+|&)){0,5}?)\s+(?:in\s+the\s+[\w\s]{2,40}?\s+(?:practice|group|team|division|unit)\s+)?(?:at|with)\s+${ORG}`, 'g')
const FOUNDED = new RegExp(String.raw`\b(?:co-)?founded\s+${ORG}(?:\s+and\s+served\s+as\s+its\s+([A-Z][\w&, ]+?))?(?=[,.;]|\s+where|\s+and\b|$)`, 'g')
const JOINED = new RegExp(String.raw`\bjoined\s+(?:us|the company|[A-Z][\w& ]+?)\s+as\s+([A-Z][\w,&\- ]+?)\s+in\s+((?:${MONTH_NAMES.join('|')})\s+\d{4}|\d{4})`, 'i')
const NOT_TITLE = /^(group|number|team|company|career|range|variety|leader in|member|part)$/i

const linkText = (s: string) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
const sentences = (s: string) => s.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z“"])/).map(x => x.trim()).filter(Boolean)

/** The prose of a pasted bio: menus, link lists, breadcrumbs and footers dropped. */
export function bioText(text: string): string {
  return String(text || '').split(/\r?\n/).map(l => clean(linkText(l)).replace(/^[*•\-]\s*/, ''))
    .filter(l => l.split(' ').length >= 12 && !/©|cookie|privacy policy|terms of use|trademark/i.test(l))
    .join('\n\n')
}

/** Facts from a written bio: past roles, degrees, achievements and personal interests. */
export function bioFacts(text: string, name: string, currentCompany = ''): { positions: ProfilePosition[]; education: ProfileEducation[]; achievements: string[]; personal: string[]; experience: string[] } {
  const prose = bioText(text)
  const flat = prose.replace(/\s+/g, ' ')
  const education: ProfileEducation[] = []
  for (const m of flat.matchAll(EDU)) {
    const institution = m[3].trim().replace(/\s+(and|in)$/, '')
    if (!education.some(e => e.institution === institution && e.degree === m[1])) education.push({ institution, degree: m[1].length <= 10 ? m[1].replace(/\s+/g, '') : m[1], field: m[2]?.trim() || undefined, confidence: 0.8 })
  }
  const positions: ProfilePosition[] = []
  const add = (title: string, company: string, start = '') => {
    title = title.trim().replace(/[,\s]+$/, ''); company = company.trim().replace(/[’']s$/, '').replace(/[,.\s]+$/, '')
    if (!title || !company || NOT_TITLE.test(title) || title.split(' ').length > 12) return
    if (positions.some(p => p.company_name?.toLowerCase() === company.toLowerCase())) return
    positions.push({ title: title[0].toUpperCase() + title.slice(1), company_name: company, start_date: start || undefined, end_date: start ? '' : undefined, attribution: 'PERSON_DIRECT', confidence: 0.75 })
  }
  const joined = JOINED.exec(flat)
  if (joined && currentCompany) {
    const [mon, yr] = joined[2].split(' ')
    add(joined[1], currentCompany, yr ? `${yr}-${String(MONTH_NAMES.indexOf(mon.toLowerCase()) + 1).padStart(2, '0')}` : mon)
  }
  for (const m of flat.matchAll(FOUNDED)) add(m[2] ? `Founder, ${m[2]}` : 'Founder', m[1])
  for (const m of flat.matchAll(ROLE_AT)) add(m[1], m[2])
  const all = sentences(prose)
  const first = clean(name).split(' ')[0] || ''
  const achievements = all.filter(s => /\$\s?[\d.,]+\s*(billion|million|bn|mn|m|b)\b|\bIPO\b|\bPhase\s?(1|2|3|I{1,3})\b|\bapprov(al|ed)\b|\bacqui(red|sition)\b|\blaunch(ed)?\b|\bfirst[- ](in[- ]class|ever)?\b.*\b(therapy|drug|approval|product)\b|\bpatents?\b/i.test(s))
  const personal = all.filter(s => /\b(enjoy(s|ing)?|hobb(y|ies)|can be found|outside (of )?work|spare time|free time|passionate about (?!science|research)|lives (in|with)|loves?|married|children|dog|cycling|hiking|running|music)\b/i.test(s))
  const experience = all.filter(s => /\b\d+\+?\s+years\b/i.test(s) && !personal.includes(s)).slice(0, 2)
  return { positions, education, achievements: achievements.filter(s => !personal.includes(s)).slice(0, 6), personal: personal.slice(0, 4), experience: first ? experience : experience }
}

/** A profile from a pasted bio or About text. */
export function profileFromBio(text: string, name: string, currentCompany = ''): ProfileExtraction {
  const about = bioText(text) || String(text || '').trim()
  const f = bioFacts(text, name, currentCompany)
  const claims = [
    `Professional summary: ${about.slice(0, 600)}`,
    ...f.experience.map(s => `Experience: ${s}`),
    ...f.achievements.map(s => `Achievement: ${s}`),
    ...f.personal.map(s => `Personal: ${s}`),
  ]
  return { claims, about, currentTitle: '', headline: '', currentCompany: '', location: '', skills: [], certifications: [], activities: [], positions: f.positions, education: f.education, themes: [], keywords: [], works: [] }
}

/** The person's own LinkedIn link, from a copy that kept its links (markdown): taken only
 *  from the line with their name, never from sidebars, messaging or other people. */
export function linkedinUrlIn(text: string, name: string): string | null {
  const parts = words(name)
  if (!parts.length) return null
  const short = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : ''
  for (const line of String(text || '').split(/\r?\n/).slice(0, 80)) {
    const m = /^\s*\[([^\]]+)\]\((https:\/\/(?:[a-z]{2,3}\.)?(?:www\.)?linkedin\.com\/in\/([A-Za-z0-9\-_%]+))\/?[^)]*\)\s*$/.exec(line)
    if (!m) continue
    const label = clean(m[1]).toLowerCase()
    if (parts.every(w => label.includes(w)) || (short && label === short)) return `https://www.linkedin.com/in/${m[3]}`
  }
  return null
}

// ---------- Rapport notes from a LinkedIn page ----------
// What a person publicly shows beyond their CV: whose posts they comment on and what they
// say, who and what they follow, volunteering, causes, languages, honours and
// recommendations. Stored as written (quoted); nothing is inferred from it.

const HEADING = /^(about|activity|featured|experience|education|licenses & certifications|skills|publications|patents|projects|honors & awards|volunteering|courses|top skills|following|interests|recommendations|causes|languages|people similar to .*|people also viewed|people you may know|more profiles for you|explore premium profiles|you might like|pages for you|connect with more people)$/i
const FILLER = /^(-{2,}|[*•·\-]|follow|following|connect|message|show all.*|see more|…see more|posts|comments|images|videos|documents|articles|newsletters|events|top voices|companies|groups|schools|received|given|\d[\d,]* (followers?|members?)|\d+ reactions?\d*|\d+( comments?| reposts?)?|· \d(st|nd|rd|th)\+?|\d(st|nd|rd|th)\+?|\d+[smhdwy]( •.*)?|edited|.+ logo|like|reply|repost|send|…more|\.\.\.more|feed post( number)? \d+|load more comments|see translation)$/i
const SENTENCE_DATE = /^(?:[A-Z][a-z]+ \d{1,2}, \d{4}|[A-Z][a-z]+ \d{4}), (.+)$/
const quote = (s: string, n = 160) => `“${s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s}”`

function blocks(lines: string[], test: RegExp): string[][] {
  const out: string[][] = []
  lines.forEach((l, i) => {
    if (!test.test(l)) return
    let j = i + 1
    while (j < lines.length && !HEADING.test(lines[j]) && !FOOTER.test(lines[j])) j++
    out.push(lines.slice(i + 1, j).filter(x => !FILLER.test(x) && !NAV.has(x.toLowerCase())))
  })
  return out
}

/** Rapport notes from a copied LinkedIn page, as claim texts ("Engaged: …", "Follows: …", …). */
export function linkedinRapport(text: string, name: string): string[] {
  const all = String(text || '').split(/\r?\n/).map(clean).filter(Boolean)
  const deduped = all.filter((l, i) => l !== all[i - 1])
  const first = (words(name)[0] || '').toLowerCase()
  const ws = words(name), shortName = ws.length > 1 ? `${ws[0]} ${ws[ws.length - 1][0]}.` : ''
  // Up to the footer; when footer text (the messaging overlay) comes before their name, start at the name.
  const from = deduped.findIndex(l => { const x = l.toLowerCase(); return ws.length > 0 && (ws.every(w => x.includes(w)) || (Boolean(shortName) && x.startsWith(shortName))) })
  const lines = from > 0 && deduped.slice(0, from).some(l => FOOTER.test(l)) ? deduped.slice(from) : deduped
  const end = lines.findIndex(l => FOOTER.test(l))
  const page = end > 0 ? lines.slice(0, end) : lines
  const isSelf = (x: string) => { const l = x.toLowerCase(); return Boolean(ws.length) && (l === ws.join(' ') || l === shortName || (l.startsWith(ws.join(' ')) && l.split(' ').length <= ws.length + 3 && !/ (commented|reposted|replied|liked|posted)/.test(l))) }
  const out: string[] = []
  const add = (s: string) => { if (!out.includes(s)) out.push(s) }

  // Activity: "<them> commented on <someone>’s post" with their comment next to it.
  for (const b of blocks(page, /^activity$/i)) {
    const acts = /^(.+?) (commented on|replied to|reposted|liked|celebrated|supports|loves|finds .+ insightful|found .+ insightful) (.+?)(?: • .*)?$/i
    b.forEach((l, i) => {
      const m = acts.exec(l)
      if (!m || (first && !m[1].toLowerCase().startsWith(first))) return
      const target = m[3].replace(/[’']s (post|comment|article)$/i, '').replace(/^(this|a post|a comment)$/i, '').trim()
      // Activity page: the post is shown first, then their own name, headline and comment.
      const next = b.findIndex((x, k) => k > i && acts.test(x))
      const self = b.findIndex((x, k) => k > i && (next < 0 || k < next) && isSelf(x))
      const own = self > 0 ? b.slice(self + 2, next < 0 ? undefined : next).find(x => x.split(' ').length >= 2) : undefined
      // Profile page: the comment sits right next to the "commented on" line.
      const near = own || [b[i - 1], b[i + 1]].find(x => x && !acts.test(x) && x.split(' ').length >= 3)
      const verb = m[2].toLowerCase()
      add(`Engaged: ${verb[0].toUpperCase() + verb.slice(1)}${target ? ` ${target}’s post` : ' a post'}${near && /comment|replied/i.test(verb) ? `: ${quote(near)}` : ''}`)
    })
    const own = b.findIndex(l => first && new RegExp(`^${first}.* (posted|shared) this`, 'i').test(l))
    if (own >= 0 && b[own + 1]) add(`Engaged: Posted ${quote(b[own + 1])}`)
  }
  // Following / Interests: name, then headline (people) or follower count (companies).
  for (const b of blocks(page, /^(following|interests)$/i)) {
    for (let i = 0; i < b.length; i++) {
      const who = b[i], what = b[i + 1]
      if (!who || who.split(' ').length > 8) continue
      if (what && what.split(' ').length > 2 && !HEADING.test(what)) { add(`Follows: ${who} (${what})`); i++ }
      else add(`Follows: ${who}`)
    }
  }
  for (const b of blocks(page, /^volunteering$/i)) {
    b.forEach((l, i) => { if ((DATES.test(l) || /^\d{4}( [-–] (\d{4}|present))?/i.test(l)) && b[i - 2]) add(`Volunteering: ${b[i - 2]}, ${b[i - 1]}${b[i + 1] && !DATES.test(b[i + 1]) && b[i + 1].split(' ').length <= 3 ? ` (${b[i + 1]})` : ''}`) })
  }
  for (const b of blocks(page, /^causes$/i)) if (b[0]) add(`Causes: ${b[0].replace(/\s*•\s*/g, ', ')}`)
  for (const b of blocks(page, /^languages$/i)) {
    const langs: string[] = []
    b.forEach((l, i) => { if (!/proficiency$/i.test(l)) langs.push(/proficiency$/i.test(b[i + 1] || '') ? `${l} (${b[i + 1].replace(/ proficiency$/i, '')})` : l) })
    if (langs.length) add(`Languages: ${langs.slice(0, 8).join(', ')}`)
  }
  for (const b of blocks(page, /^honors & awards$/i)) b.forEach((l, i) => { if (/^issued by /i.test(b[i + 1] || '')) add(`Honor: ${l} (${b[i + 1].replace(/^issued by /i, '')})`) })
  for (const b of blocks(page, /^recommendations$/i)) {
    b.forEach((l, i) => { const m = SENTENCE_DATE.exec(l); if (m && b[i + 1]) add(`Recommendation: ${m[1]}: ${quote(b[i + 1], 220)}`) })
  }
  return out.slice(0, 20)
}

// ---------- A LinkedIn activity page ("Show all" under Activity) ----------
const ACT_LINE = (first: string) => new RegExp(`^${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b.*\\b(commented on|replied to|reposted|posted this|shared this|liked|celebrated|supports|loves|finds .+ insightful|found .+ insightful)\\b`, 'i')

/** Their LinkedIn activity page: a LinkedIn page with their own comments, reposts or posts, and no Experience. */
export function isActivityPage(text: string, name: string): boolean {
  const t = String(text || '')
  const parts = words(name)
  if (parts.length < 2 || /(^|\n)\s*Experience\s*(\r?\n|$)/.test(t)) return false
  const lines = t.split(/\r?\n/).map(clean)
  // The activity page is headed "All activity" (or "<name>'s activity"); a profile page that hasn't
  // loaded Experience yet has an "Activity" section instead and must be copied again, not saved as activity.
  const heading = lines.some(l => /^(all activity|.{1,60}[’']s activity)$/i.test(l))
  const profileSection = lines.some(l => /^activity$/i.test(l)) && lines.some(l => /^(\d[\d,]*\+? )?connections$/i.test(l))
  if (!heading || profileSection) return false
  const act = ACT_LINE(parts[0])
  const top = t.slice(0, 6000).toLowerCase()
  const last = parts[parts.length - 1]
  const named = top.includes(last) || new RegExp(`\\b${parts[0]}\\s+${last[0]}\\.`, 'i').test(top)
  return named && lines.some(l => act.test(l))
}

/** Rapport notes from their activity page: what they commented on, reposted or posted. Nothing else is kept. */
export function activityFromClipboard(text: string, name: string): ProfileExtraction {
  const notes = linkedinRapport(`Activity\n${String(text || '').split(/\r?\n/).filter(l => !/^\s*activity\s*$/i.test(clean(l))).join('\n')}`, name).filter(n => n.startsWith('Engaged:'))
  return { claims: notes, about: '', currentTitle: '', headline: '', currentCompany: '', location: '', skills: [], certifications: [], activities: [], positions: [], education: [], themes: [], keywords: [], works: [] }
}
