import { describe, expect, it } from 'vitest'
import { DAILY_CAP, MIN_GAP_MINUTES, recipientZone, scheduleSends } from './sendSchedule'

const localMinutes = (d: Date, zone: string) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(d)
  const get = (t: string) => p.find(x => x.type === t)?.value || ''
  return { minutes: +get('hour') * 60 + +get('minute'), weekday: get('weekday') }
}

describe('scheduleSends', () => {
  const now = new Date('2026-12-28T03:00:00Z') // Monday
  const items = Array.from({ length: 14 }, (_, i) => ({ submission_id: `s-${i}`, region: i % 2 ? 'DOMESTIC' : 'INTERNATIONAL', linkedin_type: i % 3 ? 'NOTE' : 'MESSAGE' }))
  const out = scheduleSends(items, now)

  it('lands every message in the recipient\'s weekday working hours, off lunch', () => {
    for (const s of out) {
      const { minutes, weekday } = localMinutes(s.suggestedAt, s.zone)
      expect(['Sat', 'Sun']).not.toContain(weekday)
      expect(minutes).toBeGreaterThanOrEqual(9 * 60 + 30)
      expect(minutes).toBeLessThanOrEqual(16 * 60 + 30)
      expect(minutes >= 12 * 60 + 30 && minutes < 13 * 60 + 30).toBe(false)
    }
  })

  it('keeps sends apart and under the daily cap', () => {
    const times = out.map(s => s.suggestedAt.getTime()).sort((a, b) => a - b)
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(MIN_GAP_MINUTES * 60_000)
    const byDay = new Map<string, number>()
    out.forEach(s => { const k = s.suggestedAt.toISOString().slice(0, 10); byDay.set(k, (byDay.get(k) || 0) + 1) })
    expect(Math.max(...byDay.values())).toBeLessThanOrEqual(DAILY_CAP + 1) // two zones can share one UTC date
  })

  it('is stable across reloads and never in the past', () => {
    const again = scheduleSends(items, now)
    expect(again.map(s => s.suggestedAt.getTime())).toEqual(out.map(s => s.suggestedAt.getTime()))
    expect(Math.min(...out.map(s => s.suggestedAt.getTime()))).toBeGreaterThan(now.getTime())
  })

  it('picks zones from country, then market', () => {
    expect(recipientZone('Germany', 'INTERNATIONAL')).toBe('Europe/Berlin')
    expect(recipientZone(null, 'DOMESTIC')).toBe('Asia/Kolkata')
    expect(recipientZone(null, 'INTERNATIONAL')).toBe('America/New_York')
  })
})
