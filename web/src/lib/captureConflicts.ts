// Conflicts between what is already saved for a person and what a new paste says:
// a different current title or company, or the same employer with a different
// role or dates. "Only in one source" is not a conflict (bios and LinkedIn list
// different things); only disagreements are.

export type Conflict = { field: string; saved: string; found: string; saved_from: string; found_from: string }

type Position = { title?: string | null; company_name?: string | null; start_date?: string | null; end_date?: string | null; source?: string }
type Education = { institution?: string | null; degree?: string | null; start_date?: string | null; end_date?: string | null; source?: string }

const ABBR: [RegExp, string][] = [
  [/\bevp\b/g, 'executive vice president'], [/\bsvp\b/g, 'senior vice president'], [/\bvp\b/g, 'vice president'],
  [/\bceo\b/g, 'chief executive officer'], [/\bcbo\b/g, 'chief business officer'], [/\bcfo\b/g, 'chief financial officer'],
  [/\bcoo\b/g, 'chief operating officer'], [/\bcso\b/g, 'chief scientific officer'], [/\bcmo\b/g, 'chief medical officer'],
  [/\bcto\b/g, 'chief technology officer'], [/\bsr\.?\b/g, 'senior'], [/\bdir\.?\b/g, 'director'], [/\bmgr\b/g, 'manager'],
  [/\bqa\b/g, 'quality assurance'], [/\bqc\b/g, 'quality control'], [/\br&d\b/g, 'research and development'],
]
const norm = (s: string) => {
  let t = ` ${String(s || '').toLowerCase().replace(/&/g, ' and ')} `
  for (const [re, full] of ABBR) t = t.replace(re, full)
  return t.replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(and|the|of|at|for|in)\b/g, ' ').replace(/\s+/g, ' ').trim()
}
const GENERIC = new Set(['inc', 'ltd', 'llc', 'limited', 'pvt', 'private', 'plc', 'gmbh', 'ag', 'sa', 'co', 'corp', 'corporation', 'company', 'group', 'pharma', 'pharmaceuticals', 'pharmaceutical', 'labs', 'laboratories', 'therapeutics', 'biotherapeutics', 'bio', 'biosciences', 'usa', 'us', 'india', 'partners', 'ventures', 'venture', 'capital', 'university', 'college', 'school', 'institute', 'medical', 'business', 'sciences', 'science', 'technology', 'state'])
const keyWords = (s: string) => norm(s).split(' ').filter(w => w.length > 2 && !GENERIC.has(w))
/** Two names for the same organisation ("Qiming USA Ventures" / "Qiming Venture Partners USA"). */
export const sameOrg = (a?: string | null, b?: string | null) => {
  if (!a || !b) return false
  const x = keyWords(a), y = keyWords(b)
  if (!x.length || !y.length) return norm(a) === norm(b)
  return x.some(w => y.includes(w))
}
/** Titles agree when one contains the other once abbreviations are spelled out (CEO ⊂ "Founder, CEO & President"). */
// A job title names a role; "15yrs exp AR&D" (typed into LinkedIn's title box) doesn't, so it can't disagree.
const ROLE_WORD = /\b(manager|scientist|director|head|lead|leader|officer|analyst|chemist|associate|engineer|president|vp|consultant|specialist|fellow|professor|researcher|executive|intern|supervisor|chief|founder|partner|coordinator|technician|administrator|advisor|adviser|principal|investigator|ceo|cfo|cto|coo|cso|cbo|evp|svp|owner|member|trainee|assistant|officer|board|chair)\b/i
export const isJobTitle = (t?: string | null) => ROLE_WORD.test(String(t || ''))
export const sameTitle = (a?: string | null, b?: string | null) => {
  if (!a || !b) return true
  if (!isJobTitle(a) || !isJobTitle(b)) return true
  const x = norm(a), y = norm(b)
  return x === y || x.includes(y) || y.includes(x)
}
const year = (d?: string | null) => (d ? String(d).slice(0, 4) : '')
const isCurrent = (p: Position) => Boolean(p.start_date) && !p.end_date
const label = (p: Position) => `${p.title || 'Role'} at ${p.company_name}${p.start_date ? ` (${year(p.start_date)}–${p.end_date ? year(p.end_date) : 'present'})` : ''}`

export function findConflicts(
  saved: { title?: string | null; company?: string | null; positions: Position[]; education: Education[] },
  found: { currentTitle?: string; currentCompany?: string; positions: Position[]; education: Education[] },
  foundFrom: string,
): Conflict[] {
  const out: Conflict[] = []
  const current = found.positions.find(isCurrent)
  const newTitle = found.currentTitle || current?.title || ''
  const newCompany = found.currentCompany || current?.company_name || ''
  if (saved.company && newCompany && !sameOrg(saved.company, newCompany))
    out.push({ field: 'Current company', saved: saved.company, found: newCompany, saved_from: 'contact record', found_from: foundFrom })
  else if (saved.title && newTitle && !sameTitle(saved.title, newTitle))
    out.push({ field: 'Current title', saved: saved.title, found: newTitle, saved_from: 'contact record', found_from: foundFrom })
  for (const p of found.positions) {
    for (const q of saved.positions) {
      if (!sameOrg(p.company_name, q.company_name)) continue
      // Same employer, both with start dates far apart: likely two different stints, not a conflict.
      if (p.start_date && q.start_date && Math.abs(Number(year(p.start_date)) - Number(year(q.start_date))) > 3) continue
      const titleDiffers = !sameTitle(p.title, q.title)
      const startDiffers = Boolean(p.start_date && q.start_date && year(p.start_date) !== year(q.start_date))
      const endDiffers = Boolean(p.start_date && q.start_date && (isCurrent(p) !== isCurrent(q) || (p.end_date && q.end_date && year(p.end_date) !== year(q.end_date))))
      if (titleDiffers || startDiffers || endDiffers) {
        const field = `Role at ${q.company_name}`
        if (!out.some(c => c.field === field)) out.push({ field, saved: label(q), found: label(p), saved_from: q.source || 'saved', found_from: foundFrom })
      }
    }
  }
  for (const e of found.education) {
    for (const f of saved.education) {
      if (!sameOrg(e.institution, f.institution) || !e.degree || !f.degree || !sameTitle(e.degree, f.degree)) continue
      if (e.end_date && f.end_date && year(e.end_date) !== year(f.end_date))
        out.push({ field: `Education at ${f.institution}`, saved: `${f.degree} (${year(f.end_date)})`, found: `${e.degree} (${year(e.end_date)})`, saved_from: f.source || 'saved', found_from: foundFrom })
    }
  }
  return out
}

/** A short name for where a saved fact came from. */
export function sourceName(url?: string | null): string {
  const u = String(url || '')
  if (!u) return 'saved'
  if (u.includes('#bio')) return 'pasted bio'
  if (u.includes('#activity')) return 'pasted LinkedIn activity'
  if (u.includes('#about')) return 'pasted About text'
  if (u.includes('#sections')) return 'pasted LinkedIn section'
  if (/linkedin\.com|manual:\/\//.test(u)) return 'pasted LinkedIn profile'
  try { return new URL(u).hostname.replace(/^www\./, '') } catch { return 'saved' }
}

/** Conflicts from a person's recent captures (newest first), one per field: the newest wins. */
export function latestConflicts(rows: { conflicts?: Conflict[] | null; created_at?: string; status?: string }[]): (Conflict & { created_at?: string })[] {
  const out: (Conflict & { created_at?: string })[] = []
  for (const r of rows) {
    if (r.status && r.status !== 'COMPLETED') continue
    for (const c of r.conflicts || []) if (c?.field && !out.some(x => x.field === c.field)) out.push({ ...c, created_at: r.created_at })
  }
  return out
}
