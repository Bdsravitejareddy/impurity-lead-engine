// Turns any compound name into the drug(s) whose buyers we want. Many queries are
// impurities, reagents or salts ("N-Benzyl-1-phenylmethanamine hydrochloride"), which
// appear in no FDA record. PubChem (free, allows browser requests) knows the common
// name (Dibenzylamine) and pharmacopoeia synonyms such as "Norepinephrine EP
// Impurity F", which name the parent drug.

type Fetch = (url: string) => Promise<any>

export type ParentDrug = { drug: string; as: string }
export type Resolution = { input: string; common: string | null; parents: ParentDrug[] }

const SALT = /\b(mono|di|tri)?(hydrochloride|hydrobromide|hcl|hbr|sodium|potassium|calcium|magnesium|mesylate|besylate|tosylate|maleate|fumarate|tartrate|bitartrate|succinate|phosphate|sulfate|sulphate|citrate|acetate|nitrate|oxalate|salt|hydrate|monohydrate|dihydrate|anhydrous)\b/gi
/** "Sitagliptin phosphate monohydrate" -> "Sitagliptin". */
export const stripSalt = (name: string) => name.replace(SALT, ' ').replace(/\s+/g, ' ').replace(/[\s,;-]+$/, '').trim() || name.trim()

// European names that the FDA records under US names.
const US_NAME: Record<string, string> = {
  paracetamol: 'Acetaminophen', noradrenaline: 'Norepinephrine', adrenaline: 'Epinephrine', mesalazine: 'Mesalamine',
  salbutamol: 'Albuterol', glibenclamide: 'Glyburide', frusemide: 'Furosemide', ciclosporin: 'Cyclosporine',
  rifampicin: 'Rifampin', pethidine: 'Meperidine', isoprenaline: 'Isoproterenol', lignocaine: 'Lidocaine',
  levothyroxine: 'Levothyroxine', aciclovir: 'Acyclovir', valaciclovir: 'Valacyclovir', amoxicillin: 'Amoxicillin',
  cefalexin: 'Cephalexin', cefuroxime: 'Cefuroxime', colecalciferol: 'Cholecalciferol', bendroflumethiazide: 'Bendroflumethiazide',
}
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase())

// "Norepinephrine EP Impurity F", "Noradrenaline (Norepinephrine) EP Impurity F", "Mesalazine impurity A CRS",
// "PARACETAMOL IMPURITY K [EP IMPURITY]", "Losartan Related Compound A".
const IMPURITY_SYNONYM = /^([A-Za-z][A-Za-z -]{2,40}?)\s*(?:\(([A-Za-z][A-Za-z -]{2,40})\))?\s+(?:EP|USP|BP|JP|IP|Ph\.?\s*Eur\.?)?\s*(impurity|related compound)\s+([A-Z0-9]{1,3})\b/i

/** Parent drugs named in a compound's pharmacopoeia synonyms, with how it relates ("EP Impurity F"). */
export function parentsFromSynonyms(synonyms: string[], input = ''): ParentDrug[] {
  const own = input.toLowerCase()
  const out = new Map<string, ParentDrug>()
  for (const syn of synonyms) {
    const m = IMPURITY_SYNONYM.exec(String(syn).replace(/\s+/g, ' ').trim())
    if (!m) continue
    const pharmacopoeia = /\b(EP|USP|BP|JP|IP)\b/i.exec(syn)?.[1]?.toUpperCase()
    const relation = `${pharmacopoeia ? pharmacopoeia + ' ' : ''}${/related/i.test(m[3]) ? 'Related Compound' : 'Impurity'} ${m[4].toUpperCase()}`
    for (const raw of [m[2], m[1]]) {
      if (!raw) continue
      const name = stripSalt(raw.trim().replace(/\b(ep|usp|bp|jp|crs)\b/gi, '').trim())
      if (name.length < 4 || name.split(' ').length > 3 || own.includes(name.toLowerCase())) continue
      const drug = US_NAME[name.toLowerCase()] || titleCase(name)
      if (!out.has(drug.toLowerCase())) out.set(drug.toLowerCase(), { drug, as: relation })
    }
  }
  return [...out.values()].slice(0, 4)
}

/** The common name and parent drugs of a compound, from PubChem. Empty when PubChem doesn't know it. */
export async function resolveCompound(name: string, fetchJson: Fetch = url => fetch(url).then(r => (r.ok ? r.json() : {}))): Promise<Resolution> {
  const input = name.trim()
  const lookup = async (n: string) => (await fetchJson(`https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(n)}/synonyms/JSON`).catch(() => ({})))?.InformationList?.Information?.[0]?.Synonym as string[] | undefined
  // A salt has its own record; the pharmacopoeia names usually sit on the free base, so read both.
  const base = stripSalt(input)
  const [asTyped, asBase] = await Promise.all([lookup(input), base !== input ? lookup(base) : Promise.resolve(undefined)])
  const synonyms = [...(asBase || []), ...(asTyped || [])]
  if (!synonyms.length) return { input, common: null, parents: [] }
  // PubChem lists the preferred name first.
  const common = stripSalt(String(synonyms[0] || '')) || null
  return { input, common, parents: parentsFromSynonyms(synonyms, common || input) }
}
