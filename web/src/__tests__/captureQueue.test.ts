import { describe, expect, it } from 'vitest'
import { findConflicts, latestConflicts, sameOrg, sameTitle } from '../lib/captureConflicts'
import { activityFromClipboard, isActivityPage, linkedinRapport, linkedinUrlIn, looksLikeProfileFor, pastedPart, profileFromClipboard } from '../lib/clipboardProfile'
import { processCapture, UnreadableCapture } from '../components/CaptureQueue'

// A LinkedIn page copied with its links (markdown), for someone outside your network ("Dana K.").
const MD = `0 notifications
* Home
* [Network](https://www.linkedin.com/mynetwork)
[Dana K.](https://www.linkedin.com/in/dana-k-123/)
· 3rd
--
United States
Acme Bio
477
connections
Activity
* [Great news, congratulations!](https://www.linkedin.com/feed/update/1/)
[Dana K. commented on Lee Park’s post](https://www.linkedin.com/feed/update/1/)
1 reaction1
Experience
[Chief Business Officer](https://www.linkedin.com/company/1/)
[Acme Bio · Full-time](https://www.linkedin.com/company/1/)
[Jun 2024 - Present · 2 yrs 7 mos](https://www.linkedin.com/company/1/)
[Partner](https://www.linkedin.com/company/2/)
[North Star Venture Partners USA · Full-time](https://www.linkedin.com/company/2/)
[Jun 2022 - Sep 2023 · 1 yr 4 mos](https://www.linkedin.com/company/2/)
[CEO](https://www.linkedin.com/company/3/)
[Helix Bio](https://www.linkedin.com/company/3/)
[Oct 2012 - Jul 2019 · 6 yrs 10 mos](https://www.linkedin.com/company/3/)
Education (2)
[Harvard Business School](https://www.linkedin.com/school/1/)
[Master of Business Administration - MBA, Business Administration and Management, General](https://www.linkedin.com/school/1/)
[2000 – 2002](https://www.linkedin.com/school/1/)
More profiles for you
[Robin Grey ](https://www.linkedin.com/in/robin-grey/)
[President & CEO at Acme Bio](https://www.linkedin.com/in/robin-grey/)
LinkedIn Corporation © 2026`

describe('LinkedIn copies with links and short names', () => {
  it('matches "Dana K." to Dana Kowalski and reads roles and education', () => {
    expect(looksLikeProfileFor(MD, 'Dana Kowalski')).toBe('MATCH')
    expect(pastedPart(MD, 'Dana Kowalski')).toBe('PROFILE')
    expect(looksLikeProfileFor(MD, 'Dana Smith')).toBe('OTHER_PERSON')
    const p = profileFromClipboard(MD, 'Dana Kowalski')
    expect(p.currentTitle).toBe('Chief Business Officer')
    expect(p.positions.map(x => [x.title, x.company_name, x.start_date, x.end_date])).toEqual([
      ['Chief Business Officer', 'Acme Bio', '2024-06', ''],
      ['Partner', 'North Star Venture Partners USA', '2022-06', '2023-09'],
      ['CEO', 'Helix Bio', '2012-10', '2019-07'],
    ])
    expect(p.education.map(e => [e.institution, e.degree])).toEqual([['Harvard Business School', 'Master of Business Administration - MBA']])
    expect(p.claims.join(' ')).not.toMatch(/Robin/)
    expect(p.claims).toContain('Engaged: Commented on Lee Park’s post: “Great news, congratulations!”')
  })
  it('takes the LinkedIn link only from their own name line', () => {
    expect(linkedinUrlIn(MD, 'Dana Kowalski')).toBe('https://www.linkedin.com/in/dana-k-123')
    expect(linkedinUrlIn(MD, 'Pat Jones')).toBeNull()
  })
})

describe('conflicts between sources', () => {
  it('treats abbreviations, contained titles and renamed firms as agreeing', () => {
    expect(sameTitle('EVP, Corporate Development and Chief Business Officer', 'Chief Business Officer')).toBe(true)
    expect(sameTitle('Founder, CEO & President', 'Chief Executive Officer')).toBe(true)
    expect(sameOrg('North Star USA Ventures', 'North Star Venture Partners USA')).toBe(true)
    expect(sameOrg('Acme Bio', 'Helix Bio')).toBe(false)
  })
  it('reports a different company, title or dates — not facts only one source has', () => {
    const saved = { title: 'Head of Quality', company: 'Acme Bio', positions: [
      { title: 'Partner', company_name: 'North Star USA Ventures', source: 'pasted bio' },
      { title: 'CEO', company_name: 'Helix Bio', start_date: '2012-10', end_date: '2019-07', source: 'pasted bio' },
      { title: 'Executive', company_name: 'Celgene', source: 'pasted bio' } ], education: [] }
    const found = profileFromClipboard(MD, 'Dana Kowalski')
    const c = findConflicts(saved, found, 'pasted LinkedIn profile')
    expect(c.map(x => x.field)).toEqual(['Current title'])
    expect(c[0]).toMatchObject({ saved: 'Head of Quality', found: 'Chief Business Officer' })
    const moved = findConflicts({ ...saved, company: 'Other Pharma' }, found, 'x')
    expect(moved[0]).toMatchObject({ field: 'Current company', saved: 'Other Pharma', found: 'Acme Bio' })
    const dates = findConflicts({ title: '', company: '', education: [], positions: [{ title: 'CEO', company_name: 'Helix Bio', start_date: '2013-01', end_date: '', source: 's' }] }, found, 'x')
    expect(dates.map(x => x.field)).toEqual(['Role at Helix Bio'])
    expect(dates[0].saved).toBe('CEO at Helix Bio (2013–present)')
  })
  it('keeps the newest conflict per field', () => {
    const rows = [
      { status: 'COMPLETED', created_at: '2026-12-28T02:00:00Z', conflicts: [{ field: 'Current title', saved: 'A', found: 'B', saved_from: 'x', found_from: 'y' }] },
      { status: 'FAILED', created_at: '2026-12-28T01:30:00Z', conflicts: [{ field: 'Role at X', saved: 'A', found: 'B', saved_from: 'x', found_from: 'y' }] },
      { status: 'COMPLETED', created_at: '2026-12-28T01:00:00Z', conflicts: [{ field: 'Current title', saved: 'old', found: 'old', saved_from: 'x', found_from: 'y' }] },
    ]
    expect(latestConflicts(rows).map(c => [c.field, c.found])).toEqual([['Current title', 'B']])
  })
})

// A stand-in for the Supabase client: records writes, answers reads from fixed rows.
function fakeDb(tables: Record<string, any[]>) {
  const writes: { table: string; op: string; rows: any }[] = []
  const from = (table: string) => {
    let op = 'select', rows: any = null
    const result = () => {
      if (op === 'select') return { data: tables[table] || [], error: null }
      const list = Array.isArray(rows) ? rows : [rows]
      return { data: list.map((r: any, i: number) => ({ id: `${table}-${i}`, ...r })), error: null }
    }
    const b: any = {
      select: () => b, eq: () => b, in: () => b, gte: () => b, order: () => b, limit: () => b, neq: () => b, is: () => b, not: () => b, contains: () => b, overlaps: () => b,
      insert: (r: any) => { op = 'insert'; rows = r; writes.push({ table, op, rows: r }); return b },
      upsert: (r: any) => { op = 'upsert'; rows = r; writes.push({ table, op, rows: r }); return b },
      update: (r: any) => { op = 'update'; rows = r; writes.push({ table, op, rows: r }); return b },
      delete: () => { op = 'delete'; writes.push({ table, op, rows: null }); return b },
      single: () => Promise.resolve(op === 'select' ? { data: (tables[table] || [])[0] || null, error: null } : { data: { id: `${table}-0`, ...(Array.isArray(rows) ? rows[0] : rows) }, error: null }),
      maybeSingle: () => Promise.resolve({ data: (tables[table] || [])[0] || null, error: null }),
      then: (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad),
    }
    return b
  }
  return { db: { from, rpc: async () => ({ data: null, error: null }) }, writes }
}

describe('background save of a queued capture', () => {
  it('saves the profile, sets the LinkedIn link and reports conflicts', async () => {
    const { db, writes } = fakeDb({
      contacts: [{ id: 'c1', display_name: 'Dana Kowalski', title: 'Head of Quality', company_id: 'co1', profile_url: null, department: null }],
      companies: [{ legal_name: 'Acme Bio' }],
      contact_sources: [], contact_positions: [], contact_education: [], contact_jtbd: [], contact_claims: [], contact_research_runs: [],
    })
    const r = await processCapture(db, { id: 'q1', contact_id: 'c1', part: 'PROFILE', raw_text: MD, source_url: null, attempts: 1 })
    expect(r).toMatchObject({ roles: 3, education: 1 })
    expect(r.conflicts.map((c: any) => c.field)).toEqual(['Current title'])
    const tablesWritten = new Set(writes.map(w => w.table))
    expect(tablesWritten.has('contact_positions')).toBe(true)
    expect(tablesWritten.has('contact_education')).toBe(true)
    const contactUpdate = writes.find(w => w.table === 'contacts' && w.op === 'update')
    expect(contactUpdate?.rows).toMatchObject({ profile_url: 'https://www.linkedin.com/in/dana-k-123' })
    // Sidebar people never end up in saved claims; their own comment does.
    const claims = JSON.stringify(writes.filter(w => w.table === 'contact_claims'))
    expect(claims).not.toMatch(/Robin/)
    expect(claims).toMatch(/Engaged: Commented on Lee Park/)
  })
})

const RAPPORT = `Dana Kowalski
Chief Quality Officer at Acme Bio
500+ connections
Activity
1,204 followers
Posts
Comments
Dana Kowalski commented on Lee Park’s post
Congratulations on the launch, a big step for patients!
3 reactions
Dana Kowalski reposted this
Experience
Chief Quality Officer
Acme Bio · Full-time
Jan 2021 - Present · 4 yrs
Volunteering
Mentor
Women in Science Network
Jan 2019 - Present · 6 yrs
Education
Recommendations
Received
Given
Sam Ortiz
· 2nd
Director, Analytical R&D
March 3, 2022, Sam worked with Dana on the same team
Dana built our impurity profiling programme from scratch and led it calmly through two FDA inspections.
Languages
English
Native or bilingual proficiency
Polish
Professional working proficiency
Causes
Science and Technology • Education
Interests
Top Voices
Companies
Pat Quinn
Founder at Bluebird Labs
12,400 followers
Follow
People you may know
Chris Bell
Engineer at Other Co
LinkedIn Corporation © 2026`

describe('rapport notes from LinkedIn', () => {
  it('keeps comments, follows, volunteering, languages, causes and recommendations — not other people', () => {
    const r = linkedinRapport(RAPPORT, 'Dana Kowalski')
    expect([...r].sort()).toEqual([
      'Engaged: Commented on Lee Park’s post: “Congratulations on the launch, a big step for patients!”',
      'Engaged: Reposted a post',
      'Volunteering: Mentor, Women in Science Network',
      'Recommendation: Sam worked with Dana on the same team: “Dana built our impurity profiling programme from scratch and led it calmly through two FDA inspections.”',
      'Languages: English (Native or bilingual), Polish (Professional working)',
      'Causes: Science and Technology, Education',
      'Follows: Pat Quinn (Founder at Bluebird Labs)',
    ].sort())
    expect(r.join(' ')).not.toMatch(/Chris Bell/)
    expect(profileFromClipboard(RAPPORT, 'Dana Kowalski').claims).toEqual(expect.arrayContaining(r))
  })
})

// Their "Show all" activity page, copied with links: other people's posts, then their own comment.
const ACTIVITY = `0 notifications
* Home
* [Network](https://www.linkedin.com/mynetwork)
[Dana K.](https://www.linkedin.com/in/dana-k-123/)
Chief Quality Officer at Acme Bio
All activity
Posts
Comments
Videos
* [Feed post number 1](https://www.linkedin.com/feed/update/1/)
[Dana K. commented on Lee Park’s post](https://www.linkedin.com/feed/update/1/)
[Lee Park](https://www.linkedin.com/in/lee-park/)
· 3rd
VP Quality at Beta Pharma
2w •
Proud of the team for finishing our nitrosamine risk assessment across 40 products this quarter.
…more
12 reactions
[Dana K.](https://www.linkedin.com/in/dana-k-123/)
Chief Quality Officer at Acme Bio
1w
Great milestone, congratulations to the whole team!
Like
Reply
* [Feed post number 2](https://www.linkedin.com/feed/update/2/)
Dana K. reposted this
Robin Grey
Founder at Bluebird Labs
3w •
We are hiring two analytical chemists in Hyderabad.
Status is online
You are on the messaging overlay. Press enter to open the list of conversations.`

describe('LinkedIn activity page', () => {
  it('is recognised, and keeps only their own comments and reposts', () => {
    expect(isActivityPage(ACTIVITY, 'Dana Kowalski')).toBe(true)
    expect(pastedPart(ACTIVITY, 'Dana Kowalski')).toBe('ACTIVITY')
    expect(isActivityPage(ACTIVITY, 'Lee Park')).toBe(false)
    expect(isActivityPage(MD, 'Dana Kowalski')).toBe(false)   // a full profile is still a profile
    const p = activityFromClipboard(ACTIVITY, 'Dana Kowalski')
    expect(p.claims).toEqual([
      'Engaged: Commented on Lee Park’s post: “Great milestone, congratulations to the whole team!”',
      'Engaged: Reposted a post',
    ])
    expect(p.positions).toEqual([])
    expect(JSON.stringify(p)).not.toMatch(/nitrosamine|hiring|Robin/)
  })
  it('saves facts only: no persona, problems or JTBD from other people’s posts', async () => {
    const { db, writes } = fakeDb({ contacts: [{ id: 'c1', display_name: 'Dana Kowalski', title: 'Chief Quality Officer', company_id: null, profile_url: 'https://www.linkedin.com/in/dana-k-123' }], contact_sources: [], contact_positions: [], contact_education: [], contact_jtbd: [] })
    const r = await processCapture(db, { id: 'q2', contact_id: 'c1', part: 'ACTIVITY', raw_text: ACTIVITY, source_url: 'https://www.linkedin.com/in/dana-k-123#activity', attempts: 1 })
    expect(r.roles).toBe(0)
    const claims = writes.filter(w => w.table === 'contact_claims').flatMap(w => w.rows).map((c: any) => c.claim_text)
    expect(claims).toEqual(['Engaged: Commented on Lee Park’s post: “Great milestone, congratulations to the whole team!”', 'Engaged: Reposted a post'])
    expect(writes.some(w => ['contact_problems', 'contact_jtbd', 'contact_positions'].includes(w.table))).toBe(false)
    const source = writes.find(w => w.table === 'contact_sources')
    expect(JSON.stringify(source?.rows)).not.toMatch(/nitrosamine|hiring/)
  })
})

describe('copies that start with LinkedIn overlay text', () => {
  const OVERLAY = 'You are on the messaging overlay. Press enter to open the list of conversations.\nCompose message\nAccessibility\n'
  it('still reads roles and education when the messaging overlay comes first', () => {
    const p = profileFromClipboard(OVERLAY + MD, 'Dana Kowalski')
    expect(p.positions.length).toBe(3)
    expect(p.education.length).toBe(1)
    expect(linkedinRapport(OVERLAY + MD, 'Dana Kowalski').join('\n')).toMatch(/Engaged: Commented on Lee Park/)
  })
  it('a copy that gives nothing fails without touching what is saved', async () => {
    const { db, writes } = fakeDb({
      contacts: [{ id: 'c1', display_name: 'Dana Kowalski', title: 'Head of Quality', company_id: null, profile_url: null }],
      contact_sources: [], contact_positions: [], contact_education: [],
    })
    const junk = 'Dana Kowalski\n0 notifications\nExperience\nEducation\n477 connections\n' + 'Home\n'.repeat(60)
    await expect(processCapture(db, { id: 'q3', contact_id: 'c1', part: 'PROFILE', raw_text: junk, source_url: null, attempts: 1 })).rejects.toBeInstanceOf(UnreadableCapture)
    expect(writes.length).toBe(0)
  })
})
