// Sort orders for the People list.
import { verifiedChannelDate } from '../data/integrity'

export type ContactSort = 'fit' | 'quality' | 'complete' | 'contactability' | 'opportunities' | 'role' | 'recent_touch' | 'verified' | 'name' | 'company'

export const CONTACT_SORTS: [ContactSort, string][] = [
  ['fit', 'Best fit'], ['quality', 'Quality'], ['complete', 'Most complete profile'], ['contactability', 'Easiest to reach'],
  ['opportunities', 'Most opportunities'], ['role', 'Role confidence'], ['recent_touch', 'Last contacted'],
  ['verified', 'Recently verified'], ['name', 'Name A–Z'], ['company', 'Company A–Z'],
]

const REACH: Record<string, number> = { VERIFIED_PUBLIC: 5, PATTERN_CONFIRMED: 4, PROFESSIONAL: 3, ROLE_ONLY: 2, STALE: 1, UNKNOWN: 0 }
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? (n > 0 && n <= 1 ? n * 100 : n) : -1 }
const time = (v: unknown) => { const t = v ? new Date(String(v)).getTime() : NaN; return Number.isFinite(t) ? t : -1 }
const name = (c: any) => String(c.display_name || c.name || '')

/** How many of title, function, LinkedIn, email and a full first name are on file (0–5). */
export function profileCompleteness(c: any): number {
  const fullName = !/^\s*(\p{L}\.?\s+)+\S+\s*$/u.test(name(c))
  return [c.title, c.function || c.department, c.profile_url, c.email || c.primary_email].filter(v => String(v || '').trim()).length + (fullName ? 1 : 0)
}

const KEY: Record<ContactSort, (c: any) => number | string> = {
  fit: c => num(c.role_fit_score),
  quality: c => num(c.quality),
  complete: c => profileCompleteness(c),
  contactability: c => REACH[String(c.contactability || 'UNKNOWN')] ?? 0,
  opportunities: c => Number(c.linked_opportunities || 0),
  role: c => num(c.current_role_confidence),
  recent_touch: c => time(c.outreach?.lastTouchAt),
  verified: c => time(c.last_verified ?? verifiedChannelDate(c)),
  name: c => name(c).toLowerCase(),
  company: c => String(c.company || '').toLowerCase(),
}

/** Numbers sort high → low and text A → Z by default; `reverse` flips it. Ties fall back to best fit, then name. */
export function sortContacts<T>(rows: T[], by: ContactSort, reverse = false): T[] {
  const key = KEY[by]
  const text = by === 'name' || by === 'company'
  return [...rows].sort((a: any, b: any) => {
    const x = key(a), y = key(b)
    let d = text ? String(x).localeCompare(String(y)) : Number(y) - Number(x)
    if (reverse) d = -d
    return d || num(b.role_fit_score) - num(a.role_fit_score) || name(a).localeCompare(name(b))
  })
}
