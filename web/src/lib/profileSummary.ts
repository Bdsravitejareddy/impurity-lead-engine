// One line per person: what they do, what they know, and what they have
// actually done (papers, patents, press, conferences, replies). Built only
// from stored evidence; nothing is guessed. Example:
//   "Head of Analytical R&D at Lupin · sitagliptin, nitrosamines · 3 papers (latest 2024), quoted in company news"

const year = (value: any) => { const m = String(value || '').match(/\d{4}/); return m ? Number(m[0]) : 0 }
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const THEME_WORDS: [RegExp, string][] = [
  [/nitrosamine|ndsri/i, 'nitrosamines'], [/genotox|mutagen/i, 'genotoxic impurities'], [/degrad/i, 'degradation studies'],
  [/stability/i, 'stability'], [/impurit/i, 'impurity profiling'], [/method (development|validation)|validation/i, 'method validation'],
  [/regulator|cmc|dossier|anda|dmf/i, 'regulatory CMC'], [/quality|gmp|qc\b|qa\b/i, 'quality'], [/process|synthesis|route/i, 'process chemistry'],
  [/procure|sourcing|purchas/i, 'sourcing'], [/formulat/i, 'formulation'], [/analytical|hplc|lc-?ms|chromatograph/i, 'analytical chemistry'],
]

function themesFrom(texts: string[]): string[] {
  const found: string[] = []
  for (const [pattern, label] of THEME_WORDS) if (texts.some(t => pattern.test(t)) && !found.includes(label)) found.push(label)
  return found
}

function cleanTitle(title?: string): string {
  return String(title || '').replace(/\s+/g, ' ').replace(/[,;].*$/, '').trim().slice(0, 60)
}

export function summarizeProfile(c: any, company?: string): string {
  const intel = c?.intelligence || {}
  const works: any[] = intel.works || []
  const sources: any[] = intel.sources || []
  const evidence: any[] = c?.evidence || []

  const title = cleanTitle(c?.title || intel.positions?.find((p: any) => !p.end_date)?.title)
  const where = company || c?.company
  const role = title ? `${title}${where ? ` at ${where}` : ''}` : (c?.function || c?.department ? `${c.function || c.department}${where ? ` at ${where}` : ''}` : (where ? `Works at ${where}` : 'Role unknown'))

  const molecules = Array.from(new Set([
    ...works.flatMap(w => w.molecules || []),
    ...(c?.molecule_history || []).map((m: any) => m.molecule_name),
  ].filter(Boolean).map((m: string) => m.toLowerCase()))).slice(0, 2)
  const themes = themesFrom([
    ...works.flatMap(w => [w.title, w.topic, ...(w.technical_themes || [])]),
    ...(intel.themes || []).map((t: any) => t.theme),
    c?.title || '',
  ].filter(Boolean).map(String))
  const expertise = [...molecules, ...themes.filter(t => !(t === 'quality' && themes.length > 1))].slice(0, 3)

  const papers = works.filter(w => /PUBLICATION|ARTICLE|PAPER/i.test(w.work_type || ''))
  const patents = works.filter(w => /PATENT/i.test(w.work_type || ''))
  const kinds = new Set([...evidence.map(e => e.source_type), ...sources.map(s => s.source_type)].map(k => String(k || '').toLowerCase()))
  const behaviour: string[] = []
  if (papers.length) { const latest = Math.max(...papers.map(p => year(p.work_date))); behaviour.push(`${plural(papers.length, 'paper')}${latest ? ` (latest ${latest})` : ''}`) }
  if (patents.length) behaviour.push(`named on ${plural(patents.length, 'patent')}`)
  if ([...kinds].some(k => k.includes('press') || k.includes('news'))) behaviour.push('quoted in company news')
  if ([...kinds].some(k => k.includes('conference'))) behaviour.push('speaks at conferences')
  const outreach = c?.outreach
  if (outreach?.responses) behaviour.push('has replied to us')
  else if (outreach?.outbound >= 2) behaviour.push(`no reply after ${outreach.outbound} touches`)

  const parts = [role]
  if (expertise.length) parts.push(expertise.join(', '))
  if (behaviour.length) parts.push(cap(behaviour.slice(0, 2).join(', ')))
  else if (!expertise.length) parts.push('No published work found yet')
  return parts.join(' · ')
}
