// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clickLabel, sessionId, startUsageTracking, type UsageEvent } from '../lib/usageTracker'
import { deviceName, formatDuration, journey } from '../components/UsagePage'

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } } }

describe('usage sessions', () => {
  it('keeps the session while active and starts a new one after 30 idle minutes', () => {
    const store = memory()
    const a = sessionId(store, 0)
    expect(sessionId(store, 29 * 60000)).toBe(a)
    expect(sessionId(store, 29 * 60000 + 31 * 60000)).not.toBe(a)
  })
})

describe('click labels', () => {
  it('names buttons, rows and links; ignores plain text and opted-out areas', () => {
    document.body.innerHTML = `<button aria-label="Reverse order">↓</button><button><span id="in">Refresh research</span></button>
      <table><tr class="clickable-row"><td><strong>Dana Kowalski</strong></td><td>Acme</td></tr></table>
      <p id="plain">Just text</p><div data-no-track><button id="secret">Hidden</button></div>`
    expect(clickLabel(document.querySelector('button'))).toBe('Reverse order')
    expect(clickLabel(document.getElementById('in'))).toBe('Refresh research')
    expect(clickLabel(document.querySelector('td'))).toBe('Row: Dana Kowalski')
    expect(clickLabel(document.getElementById('plain'))).toBeNull()
    expect(clickLabel(document.getElementById('secret'))).toBeNull()
  })
})

describe('tracking in the page', () => {
  afterEach(() => { vi.useRealTimers() })
  it('records page views, time on page and clicks, and never typed text', async () => {
    vi.useFakeTimers()
    const sent: UsageEvent[] = []
    document.body.innerHTML = '<button>Contacts</button><input id="q">'
    history.replaceState({}, '', '/today')
    const stop = startUsageTracking((_s, events) => { sent.push(...events) }, { flushEvery: 1000 })
    vi.advanceTimersByTime(5000)
    document.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    ;(document.getElementById('q') as HTMLInputElement).value = 'secret search'
    document.getElementById('q')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }))
    history.pushState({}, '', '/contacts')
    vi.advanceTimersByTime(3000)
    stop()
    expect(sent.map(e => e.kind + ':' + e.path + (e.label ? ':' + e.label : ''))).toEqual([
      'PAGE_VIEW:/today', 'CLICK:/today:Contacts', 'PAGE_TIME:/today', 'PAGE_VIEW:/contacts', 'PAGE_TIME:/contacts'])
    expect(sent.find(e => e.kind === 'PAGE_TIME' && e.path === '/today')!.ms).toBeGreaterThanOrEqual(5000)
    expect(JSON.stringify(sent)).not.toMatch(/secret/)
  })
})

describe('usage report helpers', () => {
  it('formats durations and devices', () => {
    expect(formatDuration(42000)).toBe('42s')
    expect(formatDuration(125000)).toBe('2m 05s')
    expect(formatDuration(3720000)).toBe('1h 02m')
    expect(deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36')).toBe('Chrome on Mac')
  })
  it('builds a journey with time on each page', () => {
    const steps = journey([
      { kind: 'PAGE_VIEW', path: '/today', t: '1' }, { kind: 'CLICK', path: '/today', label: 'Contacts', t: '2' },
      { kind: 'PAGE_TIME', path: '/today', ms: 60000, t: '3' }, { kind: 'PAGE_VIEW', path: '/contacts', t: '3' },
    ])
    expect(steps.map(s => s.kind)).toEqual(['PAGE_VIEW', 'CLICK', 'PAGE_VIEW'])
    expect(steps[0].ms).toBe(60000)
  })
})
