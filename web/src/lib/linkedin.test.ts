import { describe, expect, it } from 'vitest'
import { companyKeyword, connectionNote, discoveryMessage, fullName, linkedinLink } from './linkedin'

const keywords = (url: string) => new URL(url).searchParams.get('keywords')

describe('linkedin search keywords', () => {
  it('expands "A. Lux" from alberto.lux@… and keeps only the distinctive company word', () => {
    expect(keywords(linkedinLink('A. Lux', 'HERITAGE PHARMS INC', null, 'alberto.lux@mail.polimi.it').url)).toBe('Alberto Lux Heritage')
    expect(fullName('A. Lux', 'lux_alberto@example.com')).toBe('Alberto Lux')
    expect(fullName('A Lux', 'alberto-lux@example.com')).toBe('Alberto Lux')
  })

  it('does not expand without a real first name in the email', () => {
    expect(fullName('A. Lux', 'a.lux@example.com')).toBe('A. Lux')
    expect(fullName('A. Lux', 'benito.lux@example.com')).toBe('A. Lux')
    expect(fullName('A. Lux', 'alberto.rossi@example.com')).toBe('A. Lux')
    expect(fullName('Alberto Lux', 'al.lux@example.com')).toBe('Alberto Lux')
  })

  it('ignores role inboxes', () => {
    expect(fullName('Q. Assurance', 'qa.assurance@example.com')).toBe('Q. Assurance')
    expect(fullName('I. Sales', 'info.sales@example.com')).toBe('I. Sales')
    expect(keywords(linkedinLink('S. Lux', 'Taro', null, 'sales.lux@example.com').url)).toBe('S. Lux Taro')
  })

  it('drops FDA abbreviations, legal forms and generic industry words', () => {
    expect(companyKeyword('HERITAGE PHARMS INC')).toBe('Heritage')
    expect(companyKeyword('TARO PHARM INDS')).toBe('Taro')
    expect(companyKeyword("Dr. Reddy's Laboratories Limited")).toBe("Reddy's")
    expect(companyKeyword('Sun Pharmaceutical Industries Limited')).toBe('Sun')
    expect(companyKeyword('Takeda Pharmaceuticals U.S.A., Inc.')).toBe('Takeda')
    expect(companyKeyword('HIKMA HLTHCARE INTL')).toBe('Hikma')
    expect(companyKeyword('Pharmaceutical Laboratories Inc')).toBe('Pharmaceutical')
    expect(keywords(linkedinLink('Jane Doe', 'TARO PHARM INDS').url)).toBe('Jane Doe Taro')
    expect(keywords(linkedinLink('Jane Doe', "Dr. Reddy's Laboratories Limited").url)).toBe("Jane Doe Reddy's")
    expect(keywords(linkedinLink('Jane Doe', null).url)).toBe('Jane Doe')
  })

  it('strips middle initials, honorifics and degrees', () => {
    expect(keywords(linkedinLink('Ian W Ashworth', 'AstraZeneca').url)).toBe('Ian Ashworth AstraZeneca')
    expect(keywords(linkedinLink('Dr. Ian W. R. Ashworth, Ph.D.', 'AstraZeneca').url)).toBe('Ian Ashworth AstraZeneca')
    expect(fullName('Prof. Maria Rossi MBA')).toBe('Maria Rossi')
  })

  it('still prefers a saved profile URL', () => {
    expect(linkedinLink('A. Lux', 'HERITAGE PHARMS INC', 'https://www.linkedin.com/in/alux', 'alberto.lux@mail.polimi.it')).toEqual({ url: 'https://www.linkedin.com/in/alux', kind: 'profile' })
  })

  it('greets by the expanded first name', () => {
    const name = fullName('A. Lux', 'alberto.lux@mail.polimi.it')
    expect(connectionNote({ name })).toMatch(/^Hi Alberto,/)
    expect(discoveryMessage({ name })).toMatch(/^Thanks for connecting, Alberto\./)
  })
  it('searches by name only when the company comes from an old paper', () => {
    const now = new Date('2026-12-26')
    expect(keywords(linkedinLink('Marika Kamberi', 'ALZA Corporation', null, null, '2004-05-01', now).url)).toBe('Marika Kamberi')
    expect(keywords(linkedinLink('Marika Kamberi', 'ALZA Corporation', null, null, '2023-05-01', now).url)).toBe('Marika Kamberi Alza')
  })
})
