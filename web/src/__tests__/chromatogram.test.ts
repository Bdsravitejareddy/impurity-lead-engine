import { describe, expect, it } from 'vitest'
import { MAX_PEAKS, buildChromatogram, daysSinceSignal, firstNameOf, greeting, hasFdaFiling, spread, tracePath, windowLabel } from '../lib/chromatogram'

const buildPeaks = (...args: Parameters<typeof buildChromatogram>) => buildChromatogram(...args).peaks

const NOW = new Date('2026-12-26T12:00:00Z').getTime()
const lead = (id: string, score: number, date: string, types: string[] = [], priority = 'HIGH') => ({
  id, account: { company: id }, opportunity: { score, priority, molecule: 'm' }, evidence: [{ date, signal_types: types, url: '' }],
})

describe('lead chromatogram', () => {
  it('places each lead by how recent its newest evidence is', () => {
    expect(daysSinceSignal(lead('a', 50, '2026-12-23'), NOW)).toBe(3)
    expect(daysSinceSignal({ evidence: [] }, NOW)).toBeNaN()
    expect(daysSinceSignal(lead('f', 50, '2027-03-01'), NOW)).toBeNaN()
  })

  it('uses a 90-day window when it holds enough leads, ordered left to right, height from score', () => {
    const recent = Array.from({ length: 8 }, (_, i) => lead(`r${i}`, 30 + i, '2026-12-01'))
    const { peaks: all, windowDays } = buildChromatogram([...recent, lead('old', 99, '2026-06-01')], 'all', [], NOW)
    expect(windowDays).toBe(90)
    expect(all.map(p => p.key)).not.toContain('old')
    const peaks = buildPeaks([lead('new', 90, '2026-12-25'), lead('mid', 40, '2026-11-26')], 'all', [], NOW)
    expect(peaks.map(p => p.key)).toEqual(['mid', 'new'])
    expect(peaks[1].y).toBe(0.9)
    expect(peaks[1].x).toBeGreaterThan(peaks[0].x)
  })

  it('filters by Claude verdict (or HOT when unanalysed) and by FDA filing', () => {
    const leads = [lead('a', 70, '2026-12-20', ['regulatory_application'], 'HOT'), lead('b', 60, '2026-12-20', [], 'HIGH')]
    expect(buildPeaks(leads, 'pursue', [], NOW).map(p => p.key)).toEqual(['a'])
    expect(buildPeaks(leads, 'pursue', [{ opportunity_id: 'b', verdict: 'PURSUE' } as any, { opportunity_id: 'a', verdict: 'WATCH' } as any], NOW).map(p => p.key)).toEqual(['b'])
    expect(buildPeaks(leads, 'fda', [], NOW).map(p => p.key)).toEqual(['a'])
    expect(hasFdaFiling({ evidence: [{ url: 'https://www.accessdata.fda.gov/x' }] })).toBe(true)
  })

  it('widens the window when recent evidence is thin', () => {
    const { peaks, windowDays } = buildChromatogram([lead('a', 70, '2019-12-02'), lead('b', 60, '2020-12-01')], 'all', [], NOW)
    expect(peaks).toHaveLength(2)
    expect(windowDays).toBeGreaterThanOrEqual(2581)
    expect(windowLabel(90)).toBe('90 days ago')
    expect(windowLabel(365)).toBe('1 year ago')
    expect(windowLabel(2610)).toBe('7.2 years ago')
  })

  it('caps the number of peaks and draws a closed trace path', () => {
    const many = Array.from({ length: 50 }, (_, i) => lead(`l${i}`, 50 + (i % 40), '2026-12-10'))
    expect(buildPeaks(many, 'all', [], NOW)).toHaveLength(MAX_PEAKS)
    const path = tracePath(buildPeaks([lead('a', 100, '2026-12-26')], 'all', [], NOW))
    expect(path.startsWith('M0 230.0')).toBe(true)
    const ys = path.slice(1).split(' L').map(pt => Number(pt.split(' ')[1]))
    expect(Math.min(...ys)).toBeLessThan(40)
  })

  it('keeps same-day leads apart and draws separate peaks, not a merged plateau', () => {
    const same = Array.from({ length: 5 }, (_, i) => lead(`s${i}`, 100, '2026-12-20'))
    const peaks = buildPeaks(same, 'all', [], NOW)
    const gaps = peaks.slice(1).map((p, i) => p.x - peaks[i].x)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0.0219)
    const ys = tracePath(peaks).slice(1).split(' L').map(pt => Number(pt.split(' ')[1]))
    const valleys = ys.filter((y, i) => y < 229 && i > 0 && i < ys.length - 1 && y >= ys[i - 1] && y > ys[i + 1])
    expect(valleys.length).toBe(4)
    const edge = spread([{ x: 0.99 }, { x: 0.995 }, { x: 1 }] as any).map(p => p.x)
    expect(edge[2]).toBeLessThanOrEqual(0.97)
    expect(edge[1]).toBeCloseTo(0.948)
  })

  it('greets by time of day and by first name', () => {
    expect(greeting(new Date('2026-12-26T09:00:00'))).toBe('Good morning')
    expect(greeting(new Date('2026-12-26T19:00:00'))).toBe('Good evening')
    expect(firstNameOf({ user_metadata: { full_name: 'Ravi Teja Reddy' } })).toBe('Ravi')
    expect(firstNameOf({ email: 'ravi.teja@example.com' })).toBe('Ravi')
    expect(firstNameOf({ email: 'guest@svak-intelligence.pages.dev' })).toBe('')
  })
})
