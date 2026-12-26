// A short, scannable brief of a person behind a lead, built from their
// Contact 360 intelligence: one headline, the 2-3 works most relevant to this
// molecule, a few topics. Replaces a long flat list of every claim and paper.

export type PersonBrief = {
  id: string | null
  name: string
  title: string | null
  profileUrl: string | null
  headline: string | null
  relevant: string[]
  workCount: number
  topics: string[]
  job: string | null
  observed: string[]
  inferred: string[]
}

const RELEVANT = /impurit|nitros|ndsri|degrad|genotox|mutagen|forced|stabilit|related substance|characteri|reference standard|toxicolog|acceptable intake|elucidat/i

/** "Professional summary: 56 publications indexed by OpenAlex (2022–2026), affiliated with X. Main research topics: A, B, C." -> "56 papers (2022–2026) · A, B" */
export function shortHeadline(text: string): string {
  const pubs = /(\d+)\s+publications?[^()]*(\([^)]*\))?/i.exec(text)
  const topics = /topics?:\s*([^.]+)/i.exec(text)
  const bits: string[] = []
  if (pubs) bits.push(`${pubs[1]} paper${pubs[1] === '1' ? '' : 's'}${pubs[2] ? ' ' + pubs[2] : ''}`)
  if (topics) bits.push(topics[1].split(/,\s*/).slice(0, 2).join(', '))
  return bits.length ? bits.join(' · ') : text.replace(/^Professional summary:\s*/i, '').slice(0, 140)
}

export function relevanceScore(title: string, molecule: string): number {
  const t = title.toLowerCase()
  const m = molecule.toLowerCase().split(/\s+/)[0]
  return (m.length >= 4 && t.includes(m) ? 3 : 0) + (RELEVANT.test(t) ? 2 : 0)
}

export function personBrief(contact: any, molecule: string): PersonBrief {
  const intel = contact?.intelligence || {}
  const claims: any[] = intel.claims || []
  const text = (c: any) => String(c.claim_text || c.statement || c.basis || '')
  const summary = claims.find(c => /^Professional summary:/i.test(text(c)))
  const works = (intel.works || []).filter((w: any) => w.attribution === 'PERSON_DIRECT' && w.title)
  const relevant = works
    .map((w: any) => ({ title: String(w.title).replace(/\s+/g, ' ').trim(), score: relevanceScore(String(w.title), molecule), date: String(w.work_date || '') }))
    .sort((a: any, b: any) => b.score - a.score || b.date.localeCompare(a.date))
    .filter((w: any, i: number) => w.score > 0 || i < 2)
    .slice(0, 3)
    .map((w: any) => w.title)
  const observed = [
    ...claims.filter(c => c.provenance === 'OBSERVED').map(text),
    ...works.map((w: any) => `Work: ${w.title}`),
  ].filter(Boolean)
  const inferred = [
    ...claims.filter(c => c.provenance === 'INFERRED').map(text),
    ...(intel.themes || []).map((t: any) => `Topic: ${t.theme}`),
    ...(intel.jtbd || []).map((j: any) => `Likely job: ${j.statement}`),
  ].filter(Boolean)
  return {
    id: contact?.id ? String(contact.id) : null,
    name: String(contact?.display_name || contact?.name || 'Unnamed contact'),
    title: contact?.title || null,
    profileUrl: contact?.profile_url || null,
    headline: summary ? shortHeadline(text(summary)) : null,
    relevant,
    workCount: works.length,
    topics: (intel.themes || []).map((t: any) => String(t.theme)).filter(Boolean).slice(0, 4),
    job: (intel.jtbd || [])[0]?.statement || null,
    observed,
    inferred,
  }
}
