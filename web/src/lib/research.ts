// Research: type a molecule or an impurity name, get the people worth talking
// to about it, ranked, with why and a first line to open with.
// People come from two places:
//   - your own contacts: linked to a lead on that molecule, or with their own
//     published work on it;
//   - public sources (via findBuyers): authors of impurity papers on the
//     molecule, at companies that hold FDA approvals or sell it in the US.
import { companyKey, findBuyers, findBuyersFor, type BuyerCompany, type BuyerSearch } from './compoundFinder'

export type ResearchQuery = { raw: string; parent: string; impurity: boolean }
export type ResearchPerson = {
  key: string
  name: string
  company: string
  title: string | null
  email: string | null
  contactId: string | null
  profileUrl?: string | null
  inContacts: boolean
  why: string[]
  paper: { title: string; url: string; date: string | null } | null
  score: number
  opener: string
}
export type ResearchResult = { query: ResearchQuery; people: ResearchPerson[]; companiesWithoutPeople: { name: string; why: string }[] }

// Words that describe an impurity rather than name the parent drug.
const DESCRIPTORS = new Set(['impurity', 'impurities', 'related', 'compound', 'compounds', 'substance', 'substances', 'degradant', 'degradants',
  'degradation', 'product', 'products', 'ep', 'usp', 'bp', 'jp', 'ip', 'nitroso', 'nitrosamine', 'ndsri', 'genotoxic', 'process', 'metabolite',
  'isomer', 'enantiomer', 'dimer', 'salt', 'acid', 'amide', 'ester', 'oxide', 'hydrochloride', 'hcl', 'sodium', 'potassium', 'mesylate', 'besylate',
  'maleate', 'fumarate', 'tartrate', 'succinate', 'phosphate', 'sulfate', 'citrate', 'and', 'of', 'the', 'for'])
// Only stripped when written with a hyphen ("desfluoro-sitagliptin"): many drug
// names start with these letters (hydroxyzine, isoniazid, methylphenidate).
const DESCRIPTOR_PREFIX = /^(n-nitroso|nitroso|des[a-z]*|didesmethyl|hydroxy|dehydro|dihydro|oxo|keto|methyl|ethyl|chloro|bromo|fluoro|epi|iso|nor|[0-9]+)-/
const MARKER = /^(n-nitroso|nitroso|des(fluoro|chloro|methyl|ethyl)|didesmethyl)$/

export function parseQuery(input: string): ResearchQuery {
  const raw = input.trim().replace(/\s+/g, ' ')
  const tokens = raw.toLowerCase().split(/[\s,()[\]/]+/).filter(Boolean)
  const impurity = tokens.some(t => DESCRIPTORS.has(t) && !['and', 'of', 'the', 'for', 'hydrochloride', 'hcl', 'sodium', 'potassium', 'mesylate', 'besylate', 'maleate', 'fumarate', 'tartrate', 'succinate', 'phosphate', 'sulfate', 'citrate'].includes(t))
    || tokens.some(t => MARKER.test(t) || (DESCRIPTOR_PREFIX.test(t) && t.replace(DESCRIPTOR_PREFIX, '').length >= 5))
  const candidates = tokens
    .filter(t => !DESCRIPTORS.has(t) && !MARKER.test(t) && !/^[a-z]?\d+[a-z]?$/.test(t) && t.length > 1)
    .map(t => t.replace(DESCRIPTOR_PREFIX, '').replace(/^-+|-+$/g, ''))
    .filter(t => /^[a-z][a-z-]{3,}$/.test(t))
  const parent = candidates.sort((a, b) => b.length - a.length)[0] || raw.toLowerCase()
  return { raw, parent, impurity }
}

const normName = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean)
/** "Jia Guo", "J. Guo" and "Guo, Jia" are the same person when the surname matches and first initials agree. */
export function sameName(a: string, b: string): boolean {
  const x = normName(a.includes(',') ? a.split(',').reverse().join(' ') : a), y = normName(b.includes(',') ? b.split(',').reverse().join(' ') : b)
  if (!x.length || !y.length) return false
  return x[x.length - 1] === y[y.length - 1] && x[0][0] === y[0][0]
}
const year = (date: string | null | undefined) => (date ? String(date).slice(0, 4) : '')
const yearsAgo = (date: string | null | undefined, now: number) => (date ? (now - new Date(date).getTime()) / (365.25 * 864e5) : 99)
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const short = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)

export function openerFor(p: { name: string; company: string; paper?: { title: string; date: string | null } | null; linkedLead?: boolean }, q: ResearchQuery): string {
  // A question, not a pitch, and no company name: the aim is to learn how they source.
  const first = p.name.split(/\s+/)[0]
  const what = q.impurity ? q.raw : `${title(q.parent)} impurity standards`
  if (p.paper) return `Hi ${first}, I read your ${year(p.paper.date)} paper "${short(p.paper.title, 70)}". I'm learning how teams source ${what}: in-house, pharmacopeia, catalogue or custom synthesis? Would value your view.`
  if (p.linkedLead) return `Hi ${first}, I'm learning how teams working on ${title(q.parent)} source ${what} and intermediates, and what makes it hard. Would you share how ${p.company} handles it?`
  return `Hi ${first}, I'm learning how analytical teams source ${what}. Where does your team at ${p.company} usually get them, and what is the hardest part?`
}

const matches = (text: unknown, q: ResearchQuery) => { const t = String(text || '').toLowerCase(); return Boolean(t) && (t.includes(q.parent) || t.includes(q.raw.toLowerCase())) }

/** People already in the database who are tied to this molecule. */
export function fromContacts(contacts: any[], q: ResearchQuery): ResearchPerson[] {
  const out: ResearchPerson[] = []
  for (const c of contacts || []) {
    const leads = (c.related_molecules || []).filter((m: any) => matches(m.molecule_name, q))
    const works = (c.intelligence?.works || []).filter((w: any) => matches(w.title, q) || (w.molecules || []).some((m: any) => matches(m, q)))
    const history = (c.molecule_history || []).filter((m: any) => matches(m.molecule_name, q))
    if (!leads.length && !works.length && !history.length) continue
    const why: string[] = []
    if (leads.length) why.push(`Linked to your lead on ${leads.map((m: any) => m.molecule_name).slice(0, 2).join(', ')}${leads.some((m: any) => m.priority === 'HOT') ? ' (HOT)' : ''}`)
    if (works.length) why.push(`Own work on it: ${short(String(works[0].title || works[0].topic || ''), 80)}${works.length > 1 ? ` (+${works.length - 1} more)` : ''}`)
    else if (history.length && !leads.length) why.push(`Has worked on ${history[0].molecule_name}`)
    if (c.primary_email) why.push('Email on file')
    const work = works[0]
    const paper = work ? { title: String(work.title || ''), url: String(work.url || ''), date: work.work_date || null } : null
    const name = String(c.display_name || 'Unnamed contact')
    const company = String(c.company || 'Unknown company')
    out.push({
      key: `c:${c.id}`, name, company, profileUrl: c.profile_url || null, title: c.title || null, email: c.primary_email || null, contactId: c.id ? String(c.id) : null, inContacts: true, why, paper,
      score: 50 + (leads.length ? 25 : 0) + (leads.some((m: any) => m.priority === 'HOT') ? 10 : 0) + (works.length ? 20 : 0) + (c.primary_email ? 10 : 0) + (c.title ? 5 : 0),
      opener: openerFor({ name, company, paper: paper?.title ? paper : null, linkedLead: leads.length > 0 }, q),
    })
  }
  return out
}

/** Authors of impurity papers, at companies that make or sell the drug. */
export function fromPublic(companies: BuyerCompany[], q: ResearchQuery, now = Date.now()): ResearchPerson[] {
  const out: ResearchPerson[] = []
  const specifics = normName(q.raw).filter(t => t.length >= 4 && t !== q.parent)
  for (const co of companies) {
    const holdsApproval = co.reasons.some(r => r.kind === 'fda_application')
    const sellsUS = co.reasons.some(r => r.kind === 'ndc_labeler')
    for (const p of co.people) {
      const age = yearsAgo(p.date, now)
      const specific = q.impurity && specifics.some(t => p.paper.toLowerCase().includes(t))
      const why = [`Author of "${short(p.paper, 80)}"${p.date ? ` (${year(p.date)})` : ''}`]
      if (age > 5 && age < 99) why.push(`The paper is ${Math.floor(age)} years old; they may have moved on from ${co.name}`)
      if (specific) why.push(`Paper mentions ${q.raw}`)
      if (holdsApproval) why.push(`${co.name} holds an FDA approval for ${title(q.parent)}`)
      else if (sellsUS) why.push(`${co.name} sells ${title(q.parent)} in the US`)
      if (p.email) why.push('Email found on the paper')
      out.push({
        key: `p:${co.key}:${p.name}`, name: p.name, company: co.name, title: null, email: p.email, contactId: null, inContacts: false, why,
        paper: { title: p.paper, url: p.url, date: p.date },
        score: 20 + (age <= 2 ? 20 : age <= 5 ? 10 : 0) + (p.email ? 10 : 0) + (holdsApproval ? 15 : sellsUS ? 8 : 0) + (specific ? 15 : 0),
        opener: openerFor({ name: p.name, company: co.name, paper: { title: p.paper, date: p.date } }, q),
      })
    }
  }
  return out
}

/** Join the two lists: a paper author who is already a contact becomes one richer entry. */
export function mergePeople(own: ResearchPerson[], found: ResearchPerson[], q?: ResearchQuery): ResearchPerson[] {
  const merged = [...own]
  for (const p of found) {
    const twin = merged.find(o => sameName(o.name, p.name) && companyKey(o.company) === companyKey(p.company))
    if (twin) {
      twin.why = Array.from(new Set([...twin.why, ...p.why.filter(w => !w.startsWith('Email'))]))
      if (!twin.paper?.title && p.paper) { twin.paper = p.paper; if (q) twin.opener = openerFor({ name: twin.name, company: twin.company, paper: p.paper }, q) }
      twin.email = twin.email || p.email
      twin.score += 15
      continue
    }
    if (!merged.some(o => o.key === p.key)) merged.push(p)
  }
  return merged.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
}

export async function research(input: string, contacts: any[], search: (name: string) => Promise<BuyerCompany[]> = findBuyers,
  resolveFor: ((name: string) => Promise<BuyerSearch>) | null = findBuyersFor): Promise<ResearchResult> {
  const query = parseQuery(input)
  let companies = await search(query.parent).catch(() => [] as BuyerCompany[])
  // A chemical name, reagent or salt matches no drug: find the drug it is an impurity of (via PubChem).
  if (resolveFor && !companies.some(c => c.reasons.some(r => r.kind !== 'publication'))) {
    const found = await resolveFor(query.raw).catch(() => null)
    const parent = found?.resolution?.parents?.[0]?.drug
    if (found && parent) { query.parent = parent; query.impurity = true; companies = found.companies }
  }
  const people = mergePeople(fromContacts(contacts, query), fromPublic(companies, query), query)
  const named = new Set(people.map(p => companyKey(p.company)))
  const companiesWithoutPeople = companies
    .filter(c => !named.has(c.key) && c.reasons.some(r => r.kind === 'fda_application'))
    .slice(0, 16)
    .map(c => ({ name: c.name, why: `FDA approval for ${title(query.parent)}` }))
  return { query, people, companiesWithoutPeople }
}
