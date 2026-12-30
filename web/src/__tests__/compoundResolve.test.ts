import { describe, expect, it } from 'vitest'
import { parentsFromSynonyms, resolveCompound, stripSalt } from '../lib/compoundResolve'
import { findBuyersFor } from '../lib/compoundFinder'
import { research } from '../lib/research'

// Synonyms as PubChem lists them for dibenzylamine and 4-aminophenol.
const DIBENZYLAMINE = ['Dibenzylamine', '103-49-1', 'Benzenemethanamine, N-(phenylmethyl)-', 'N-benzyl-1-phenylmethanamine', 'N-Benzylbenzylamine', 'Norepinephrine EP Impurity F', 'Noradrenaline (Norepinephrine) EP Impurity F']
const AMINOPHENOL = ['4-Aminophenol', 'Paracetamol EP Impurity K', 'Mesalazine impurity A CRS', 'Mesalamine EP Impurity  A', '4-AMINOPHENOL [USP IMPURITY]', 'PARACETAMOL IMPURITY K [EP IMPURITY]']

const fakeFetch = (routes: Record<string, any>) => async (url: string) => {
  const hit = Object.entries(routes).find(([k]) => decodeURIComponent(url).includes(k))
  return hit ? hit[1] : {}
}
const syn = (list: string[]) => ({ InformationList: { Information: [{ Synonym: list }] } })

describe('compound names to parent drugs', () => {
  it('removes salts', () => {
    expect(stripSalt('N-Benzyl-1-phenylmethanamine hydrochloride')).toBe('N-Benzyl-1-phenylmethanamine')
    expect(stripSalt('Sitagliptin phosphate monohydrate')).toBe('Sitagliptin')
  })
  it('reads parent drugs from pharmacopoeia synonyms, using US names', () => {
    expect(parentsFromSynonyms(DIBENZYLAMINE, 'Dibenzylamine')).toEqual([{ drug: 'Norepinephrine', as: 'EP Impurity F' }])
    expect(parentsFromSynonyms(AMINOPHENOL, '4-Aminophenol')).toEqual([{ drug: 'Acetaminophen', as: 'EP Impurity K' }, { drug: 'Mesalamine', as: 'Impurity A' }])
  })
  it('resolves a salt name through its free base record', async () => {
    const r = await resolveCompound('N-Benzyl-1-phenylmethanamine hydrochloride', fakeFetch({
      'name/N-Benzyl-1-phenylmethanamine hydrochloride/': syn(['N-Benzyl-1-phenylmethanamine hydrochloride', 'Dibenzylamine hydrochloride']),
      'name/N-Benzyl-1-phenylmethanamine/': syn(DIBENZYLAMINE),
    }))
    expect(r.common).toBe('Dibenzylamine')
    expect(r.parents).toEqual([{ drug: 'Norepinephrine', as: 'EP Impurity F' }])
  })
})

describe('find buyers for an impurity', () => {
  const routes = {
    'name/N-Benzyl-1-phenylmethanamine hydrochloride/': syn(['Dibenzylamine hydrochloride']),
    'name/N-Benzyl-1-phenylmethanamine/': syn(DIBENZYLAMINE),
    'active_ingredients.name:"NOREPINEPHRINE"': { results: [{ sponsor_name: 'Acme Injectables', application_number: 'ANDA123456', submissions: [{ submission_status_date: '20250101' }] }] },
  }
  it('finds the makers of the drug it is an impurity of', async () => {
    const found = await findBuyersFor('N-Benzyl-1-phenylmethanamine hydrochloride', fakeFetch(routes))
    expect(found.resolution?.parents[0]).toEqual({ drug: 'Norepinephrine', as: 'EP Impurity F' })
    expect(found.companies.map(c => c.name)).toEqual(['Acme Injectables'])
    expect(found.searched).toEqual(expect.arrayContaining(['N-Benzyl-1-phenylmethanamine', 'Norepinephrine', 'Dibenzylamine']))
  })
  it('a drug name is searched directly, without PubChem', async () => {
    let pubchem = 0
    const f = async (url: string) => { if (url.includes('pubchem')) pubchem++; return url.includes('drugsfda') && decodeURIComponent(url).includes('"SITAGLIPTIN"') ? { results: [{ sponsor_name: 'Acme', application_number: 'NDA1', submissions: [] }] } : {} }
    const found = await findBuyersFor('Sitagliptin phosphate', f)
    expect(found.companies.map(c => c.name)).toEqual(['Acme'])
    expect(found.resolution).toBeNull()
    expect(pubchem).toBe(0)
  })
  it('N-nitroso names fall back to the drug in the name', async () => {
    const f = async (url: string) => decodeURIComponent(url).includes('"SITAGLIPTIN"') ? { results: [{ sponsor_name: 'Acme', application_number: 'NDA1', submissions: [] }] } : {}
    const found = await findBuyersFor('N-nitroso sitagliptin', f)
    expect(found.companies.map(c => c.name)).toEqual(['Acme'])
    expect(found.resolution?.parents[0]).toEqual({ drug: 'sitagliptin', as: 'named in it' })
  })
  it('Research also uses the parent drug', async () => {
    const result = await research('N-Benzyl-1-phenylmethanamine hydrochloride', [], async () => [], name => findBuyersFor(name, fakeFetch(routes)))
    expect(result.query.parent).toBe('Norepinephrine')
    expect(result.query.impurity).toBe(true)
    expect(result.companiesWithoutPeople.map(c => c.name)).toEqual(['Acme Injectables'])
  })
})
