// Suggested send times for LinkedIn messages that Ravi sends by hand.
// People reply more when a message lands in their working day, and a person
// sending a few messages a day spreads them out. So each message gets a time
// inside the recipient's working hours (weekdays, 9:30–16:30 local, not over
// lunch), at least MIN_GAP_MINUTES from any other, and at most DAILY_CAP a day.
// The time is stable for a message (seeded by its id) so it does not jump
// around on every reload.

export const DAILY_CAP = 10
export const MIN_GAP_MINUTES = 40
const DAY_START = 9 * 60 + 30
const DAY_END = 16 * 60 + 30
const LUNCH = [12 * 60 + 30, 13 * 60 + 30]

const COUNTRY_ZONES: Record<string, string> = {
  india: 'Asia/Kolkata', in: 'Asia/Kolkata',
  usa: 'America/New_York', us: 'America/New_York', 'united states': 'America/New_York',
  uk: 'Europe/London', gb: 'Europe/London', 'united kingdom': 'Europe/London', ireland: 'Europe/Dublin', ie: 'Europe/Dublin',
  germany: 'Europe/Berlin', de: 'Europe/Berlin', switzerland: 'Europe/Zurich', ch: 'Europe/Zurich',
  france: 'Europe/Paris', fr: 'Europe/Paris', netherlands: 'Europe/Amsterdam', nl: 'Europe/Amsterdam',
  denmark: 'Europe/Copenhagen', dk: 'Europe/Copenhagen', belgium: 'Europe/Brussels', be: 'Europe/Brussels',
  italy: 'Europe/Rome', it: 'Europe/Rome', spain: 'Europe/Madrid', es: 'Europe/Madrid', austria: 'Europe/Vienna', at: 'Europe/Vienna',
  slovenia: 'Europe/Ljubljana', si: 'Europe/Ljubljana', croatia: 'Europe/Zagreb', hr: 'Europe/Zagreb',
  'north macedonia': 'Europe/Skopje', mk: 'Europe/Skopje', israel: 'Asia/Jerusalem', il: 'Asia/Jerusalem',
  japan: 'Asia/Tokyo', jp: 'Asia/Tokyo', china: 'Asia/Shanghai', cn: 'Asia/Shanghai', korea: 'Asia/Seoul', kr: 'Asia/Seoul',
  canada: 'America/Toronto', ca: 'America/Toronto', egypt: 'Africa/Cairo', eg: 'Africa/Cairo',
}

/** The recipient's time zone: from the company's country, else India for
 * domestic leads and US Eastern for international ones (most are US filers). */
export function recipientZone(country?: string | null, region?: string | null): string {
  const zone = COUNTRY_ZONES[String(country || '').trim().toLowerCase()]
  if (zone) return zone
  return region === 'DOMESTIC' ? 'Asia/Kolkata' : 'America/New_York'
}

function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

function zoneParts(date: Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(date)
  const get = (type: string) => parts.find(p => p.type === type)?.value || ''
  return { year: +get('year'), month: +get('month'), day: +get('day'), minutes: +get('hour') * 60 + +get('minute'), weekday: get('weekday') }
}

/** The instant when the clock in `zone` shows the given local date and minute. */
function atLocal(year: number, month: number, day: number, minutes: number, zone: string) {
  const guess = Date.UTC(year, month - 1, day, 0, minutes)
  const shown = zoneParts(new Date(guess), zone)
  const shownUtc = Date.UTC(shown.year, shown.month - 1, shown.day, 0, shown.minutes)
  return new Date(guess - (shownUtc - guess))
}

function openMinutes(minute: number) {
  // Working minutes skipping lunch: 0 .. (DAY_END - DAY_START - lunch length).
  const morning = LUNCH[0] - DAY_START
  return minute < morning ? DAY_START + minute : LUNCH[1] + (minute - morning)
}
const OPEN_LENGTH = DAY_END - DAY_START - (LUNCH[1] - LUNCH[0])

export type QueueItem = { submission_id: string; country?: string | null; region?: string | null; linkedin_type?: string | null }
export type Scheduled<T> = T & { suggestedAt: Date; zone: string }

/** Give each unsent message a suggested time. Connection notes go first. */
export function scheduleSends<T extends QueueItem>(items: T[], now = new Date(), taken: Date[] = []): Scheduled<T>[] {
  const ordered = [...items].sort((a, b) => Number(a.linkedin_type === 'MESSAGE') - Number(b.linkedin_type === 'MESSAGE'))
  const booked = [...taken]
  const out: Scheduled<T>[] = []
  for (const item of ordered) {
    const zone = recipientZone(item.country, item.region)
    const seed = hash(item.submission_id)
    let placed: Date | null = null
    for (let dayOffset = 0; dayOffset < 30 && !placed; dayOffset++) {
      const day = zoneParts(new Date(now.getTime() + dayOffset * 86_400_000), zone)
      if (day.weekday === 'Sat' || day.weekday === 'Sun') continue
      const sameDay = (d: Date) => Math.abs(d.getTime() - atLocal(day.year, day.month, day.day, 12 * 60, zone).getTime()) < 12 * 3_600_000
      if (booked.filter(sameDay).length >= DAILY_CAP) continue
      // Start at a seeded point in the working day and step until it is free.
      for (let step = 0; step < 12; step++) {
        const minute = (seed + step * 47) % OPEN_LENGTH
        const at = atLocal(day.year, day.month, day.day, openMinutes(minute), zone)
        if (at.getTime() < now.getTime() + 5 * 60_000) continue
        if (booked.some(b => Math.abs(b.getTime() - at.getTime()) < MIN_GAP_MINUTES * 60_000)) continue
        placed = at
        break
      }
    }
    placed = placed || new Date(now.getTime() + 86_400_000)
    booked.push(placed)
    out.push({ ...item, suggestedAt: placed, zone })
  }
  return out.sort((a, b) => a.suggestedAt.getTime() - b.suggestedAt.getTime())
}

export function formatAt(date: Date, zone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date)
}
