// The landing-page "lead lab": each test tube is one kind of evidence. Pouring
// tubes into the flask mixes them, and the flask shows the leads that have
// every selected kind, e.g. FDA filings + impurity science + reachable people.

export type Ingredient = { id: string; label: string; short: string; color: string; has: (lead: any) => boolean }

const IMPURITY = new Set(['degradation_product', 'impurity_characterization', 'nitrosamine_ndsri', 'genotoxic_impurity', 'reference_standard', 'stability', 'impurity_recall', 'direct_impurity_rfq', 'method_validation'])
const types = (lead: any): Set<string> => new Set((lead?.evidence || []).flatMap((e: any) => e.signal_types || []))
const urls = (lead: any): string[] => (lead?.evidence || []).map((e: any) => String(e.url || ''))
const people = (lead: any): any[] => [...(lead?.contacts || []), ...(lead?.other_company_contacts || [])]

export const INGREDIENTS: Ingredient[] = [
  { id: 'fda', label: 'FDA filings', short: 'FDA', color: '#E0602C',
    has: l => types(l).has('regulatory_application') || Boolean(l?.opportunity?.regulatory_application) || urls(l).some(u => u.includes('fda.gov')) },
  { id: 'impurity', label: 'Impurity science', short: 'Impurity', color: '#6E9E3C', has: l => [...types(l)].some(t => IMPURITY.has(t)) },
  { id: 'trials', label: 'Clinical trials', short: 'Trials', color: '#3F3D99', has: l => types(l).has('phase_ii') || types(l).has('phase_iii') },
  { id: 'news', label: 'Company news', short: 'News', color: '#F0A43A', has: l => types(l).has('company_announcement') },
  { id: 'people', label: 'Reachable people', short: 'People', color: '#1D9A94', has: l => people(l).some(p => p.email) },
]

export function countFor(leads: any[], ingredient: Ingredient): number {
  return leads.filter(ingredient.has).length
}

/** Leads that have every selected ingredient, best score first. */
export function mix(leads: any[], selected: string[]): any[] {
  const chosen = INGREDIENTS.filter(i => selected.includes(i.id))
  if (!chosen.length) return []
  return leads.filter(lead => chosen.every(i => i.has(lead)))
    .sort((a, b) => Number(b?.opportunity?.score || 0) - Number(a?.opportunity?.score || 0))
}

/** The colour of the mixture: the average of the selected liquids. */
export function mixColor(selected: string[]): string {
  const colors = INGREDIENTS.filter(i => selected.includes(i.id)).map(i => i.color)
  if (!colors.length) return '#E9E5F3'
  const rgb = colors.map(c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)))
  const avg = [0, 1, 2].map(k => Math.round(rgb.reduce((sum, c) => sum + c[k], 0) / rgb.length))
  return '#' + avg.map(v => v.toString(16).padStart(2, '0')).join('')
}

export function greeting(date = new Date()): string {
  const hour = date.getHours()
  return hour < 5 ? 'Working late' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
}

/** A first name from the signed-in user's profile or email; empty when unknown. */
export function firstNameOf(user: any): string {
  const full = user?.user_metadata?.full_name || user?.user_metadata?.name || ''
  if (full) return String(full).split(/\s+/)[0]
  const local = String(user?.email || '').split('@')[0]
  if (!local || /^guest$/i.test(local)) return ''
  const word = local.split(/[._\-\d]+/)[0]
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : ''
}
