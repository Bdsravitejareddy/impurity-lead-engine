import { describe, expect, it } from 'vitest'
import { aboutOnly, cleanLinkedInCopy, looksLikeProfileFor, pastedPart, profileFromClipboard } from '../lib/clipboardProfile'

const SAMPLE = `Skip to main content
Home
My Network
Jobs
Messaging
Notifications
Me
For Business
Igor Micovski
Igor Micovski
 He/Him
Head of Production, Pharma Raw Materials at Alkaloid AD Skopje
Skopje, North Macedonia
Contact info
500+ connections
Message
More
About
About
Pharmacist with 15 years in API production, GMP manufacturing and process scale-up.
Activity
Activity
1,204 followers
Experience
Experience
Head of Production, Pharma Raw Materials
Head of Production, Pharma Raw Materials
Alkaloid AD Skopje · Full-time
Alkaloid AD Skopje · Full-time
Jan 2019 - Present · 8 yrs
Jan 2019 - Present · 8 yrs
Skopje, North Macedonia
Skopje, North Macedonia
Production Manager
Production Manager
Alkaloid AD Skopje · Full-time
Alkaloid AD Skopje · Full-time
Mar 2012 - Dec 2018 · 6 yrs 10 mos
Mar 2012 - Dec 2018 · 6 yrs 10 mos
Education
Education
Ss. Cyril and Methodius University in Skopje
Ss. Cyril and Methodius University in Skopje
Master's degree, Pharmacy
Master's degree, Pharmacy
2005 - 2010
2005 - 2010
Skills
Skills
GMP
GMP
Interests
People also viewed`

const GROUPED = `Asha Rao
Asha Rao
Director, Analytical Development
Mumbai, India
Experience
Experience
Cipla
Cipla
Full-time · 7 yrs 2 mos
Full-time · 7 yrs 2 mos
Director, Analytical Development
Director, Analytical Development
Jan 2022 - Present · 5 yrs
Jan 2022 - Present · 5 yrs
Mumbai, Maharashtra, India
Manager, Analytical R&D
Manager, Analytical R&D
Oct 2019 - Dec 2021 · 2 yrs 3 mos
Scientist, CMC
Scientist, CMC
Nova Therapeutics · Full-time
Nova Therapeutics · Full-time
2015 - 2019 · 4 yrs
Education
Education
University of Mumbai
Master of Pharmacy
2009 - 2011
People also viewed`

describe('clipboard LinkedIn capture', () => {
  it('only takes a copied LinkedIn profile that names the person', () => {
    expect(looksLikeProfileFor(SAMPLE, 'Igor Micovski')).toBe('MATCH')
    expect(looksLikeProfileFor(SAMPLE, 'Dr. Igor Micovski')).toBe('MATCH')
    expect(looksLikeProfileFor(SAMPLE, 'Marina Chachorovska')).toBe('OTHER_PERSON')
    expect(looksLikeProfileFor('my password is hunter2', 'Igor Micovski')).toBe('NOT_PROFILE')
  })

  it('drops menus, repeated lines and the sidebar', () => {
    const text = cleanLinkedInCopy(SAMPLE, 'Igor Micovski')
    expect(text.startsWith('Igor Micovski\nHead of Production')).toBe(true)
    expect(text).not.toMatch(/My Network|Messaging|connections|People also viewed/)
  })

  it('reads roles, education and about from one company', () => {
    const p = profileFromClipboard(SAMPLE, 'Igor Micovski')
    expect(p.currentTitle).toBe('Head of Production, Pharma Raw Materials')
    expect(p.currentCompany).toBe('Alkaloid AD Skopje')
    expect(p.positions.map(x => [x.title, x.company_name, x.start_date, x.end_date])).toEqual([
      ['Head of Production, Pharma Raw Materials', 'Alkaloid AD Skopje', '2019-01', ''],
      ['Production Manager', 'Alkaloid AD Skopje', '2012-03', '2018-12'],
    ])
    expect(p.education[0]).toMatchObject({ institution: 'Ss. Cyril and Methodius University in Skopje', start_date: '2005', end_date: '2010' })
    expect(p.about).toMatch(/API production/)
  })

  it('reads several roles under one company, then the next employer', () => {
    const p = profileFromClipboard(GROUPED, 'Asha Rao')
    expect(p.positions.map(x => [x.title, x.company_name])).toEqual([
      ['Director, Analytical Development', 'Cipla'],
      ['Manager, Analytical R&D', 'Cipla'],
      ['Scientist, CMC', 'Nova Therapeutics'],
    ])
    expect(p.currentCompany).toBe('Cipla')
  })

  it('ignores the Activity feed, employment-type lines and reads the degree', () => {
    const page = `Gokhul Venkatesh Babu
Scientist at Bayer
Berkeley, California, United States
Contact info
Activity
Activity
699 followers
Posts
Comments
Gokhul Venkatesh Babu reposted this
View Bill Anderson’s profile
5d • Edited •
Experience
Experience
Bayer
Bayer
4 yrs 6 mos
Scientist
Scientist
Aug 2025 - Present · 1 yr 5 mos
Senior Associate Staff Development Scientist
Aug 2021 - Aug 2025 · 4 yrs 1 mo
California State University, Fresno
California State University, Fresno
2 yrs
Graduate Teaching Associate
Part-time
Aug 2017 - Jun 2019 · 1 yr 11 mos
Education
Education
California State University, Fresno
California State University, Fresno
Master of Science - MS, Biotechnology
Master of Science - MS, Biotechnology
2017 - 2019
2017 - 2019
Interests`
    const p = profileFromClipboard(page, 'Gokhul Venkatesh Babu')
    expect(p.works.map(w => w.title).join(' ')).not.toMatch(/reposted|View Bill|Edited|Comments/)
    expect(cleanLinkedInCopy(page, 'Gokhul Venkatesh Babu')).not.toMatch(/reposted|followers|Posts/)
    expect(p.positions.map(x => [x.title, x.company_name])).toEqual([
      ['Scientist', 'Bayer'],
      ['Senior Associate Staff Development Scientist', 'Bayer'],
      ['Graduate Teaching Associate', 'California State University, Fresno'],
    ])
    expect(p.education).toEqual([expect.objectContaining({ institution: 'California State University, Fresno', degree: 'Master of Science - MS', field: 'Biotechnology', start_date: '2017', end_date: '2019' })])
  })

  it('takes a pasted About paragraph or one section on its own', () => {
    const about = 'The advancement of medical science depends on our ability to quantify, refine, and optimize the therapies we pioneer. With a strong foundation in bioanalytical sciences, I specialize in developing analytical methods.'
    expect(pastedPart(about, 'Gokhul Venkatesh Babu')).toBe('ABOUT')
    expect(aboutOnly(about).about).toBe(about)
    expect(pastedPart('Experience\nScientist\nBayer · Full-time\nAug 2025 - Present\n' + 'x '.repeat(100), 'Gokhul Venkatesh Babu')).toBe('SECTIONS')
    expect(pastedPart(SAMPLE, 'Gokhul Venkatesh Babu')).toBe('OTHER_PERSON')
    expect(pastedPart('ok thanks', 'Gokhul Venkatesh Babu')).toBe('NOT_PROFILE')
  })

  it('a copied page without Experience is not saved as About text', () => {
    const top = `0 notifications
Home
Messaging
Ana Weber
· 3rd
Principal Analytical Scientist
Germany
Contact info
Acme Pharma
Some University
309
connections
Activity
332 followers
View Ana Weber’s profile
Ana Weber reposted this
View Max Roth’s profile
Max Roth
• 3rd+
Recruiter at Acme Pharma
Ready to shape the future of drug development? Join our early analytics team working on impurity profiling and stability.
About
Accessibility
Talent Solutions
LinkedIn Corporation © 2026
Your Own Name
You are on the messaging overlay. Press enter to open the list of conversations.`
    expect(looksLikeProfileFor(top, 'Ana Weber')).toBe('NO_SECTIONS')
    expect(pastedPart(top, 'Ana Weber')).toBe('NO_SECTIONS')
    expect(pastedPart('View Ana Weber’s profile\n' + 'word '.repeat(40), 'Ana Weber')).not.toBe('ABOUT')
  })

  it('drops the similar-people sidebar and footer, and takes About only from its section', () => {
    const page = `Ana Weber
Principal Analytical Scientist
Germany
·
Acme Pharma
309
connections
People similar to Ana Weber
View profile
Max Roth
Roshan and 99 other mutual connections
Connect with more people
Experience
Principal Scientist Analytics - Dissolution
Acme Pharma · Full-time
Jul 2024 - Present
Education
Some University logo
Some University
Dr. rer. nat., Pharmaceutical and Medicinal Chemistry
2012 – 2016
Following
Companies
LinkedIn Corporation © 2026
Your Own Name`
    const text = cleanLinkedInCopy(page, 'Ana Weber')
    expect(text).not.toMatch(/Max Roth|mutual|View profile|logo|Your Own Name|Following/)
    const p = profileFromClipboard(page, 'Ana Weber')
    expect(p.about).toBe('')
    expect(p.claims.join(' ')).not.toMatch(/Professional summary/)
    expect(p.positions[0]).toMatchObject({ title: 'Principal Scientist Analytics - Dissolution', company_name: 'Acme Pharma', start_date: '2024-07' })
    expect(p.education[0]).toMatchObject({ institution: 'Some University', degree: 'Dr. rer. nat.', start_date: '2012', end_date: '2016' })
    // The same copy always gives the same profile.
    expect(profileFromClipboard(page, 'Ana Weber')).toEqual(p)
  })
})
