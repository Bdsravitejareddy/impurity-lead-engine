// Records how the dashboard is used: page views, time on each page (only while
// the tab is visible and someone is active), and clicks on buttons, links, tabs
// and rows. Typed text is never recorded. Events are sent in batches to the
// log_usage database function, which adds the account and IP address.
// A session ends after 30 minutes without activity.

export type UsageEvent = { kind: 'PAGE_VIEW' | 'PAGE_TIME' | 'CLICK'; path: string; label?: string; ms?: number; t: string }

const SESSION_KEY = 'usage-session'
const SESSION_GAP = 30 * 60 * 1000
const IDLE_AFTER = 5 * 60 * 1000

const newId = () => globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16) })

/** The current session id, renewed after 30 minutes without activity. */
export function sessionId(store: Pick<Storage, 'getItem' | 'setItem'>, now = Date.now()): string {
  try {
    const saved = JSON.parse(store.getItem(SESSION_KEY) || 'null')
    const id = saved && now - saved.last < SESSION_GAP ? saved.id : newId()
    store.setItem(SESSION_KEY, JSON.stringify({ id, last: now }))
    return id
  } catch { return newId() }
}

/** A short, readable name for what was clicked, or null for things not worth recording. */
export function clickLabel(target: Element | null): string | null {
  const el = target?.closest?.('button, a, [role="button"], [role="tab"], [role="menuitem"], summary, select, tr.clickable-row, .navitem')
  if (!el || el.closest('[data-no-track]')) return null
  const text = (s: string | null | undefined) => String(s || '').replace(/\s+/g, ' ').trim()
  let label = text(el.getAttribute('aria-label')) || text(el.getAttribute('title'))
  if (!label && el.matches('tr')) label = 'Row: ' + text((el.querySelector('td strong') || el.querySelector('td'))?.textContent)
  if (!label && el.matches('select')) label = 'Select: ' + text((el as HTMLSelectElement).getAttribute('aria-label') || (el as HTMLSelectElement).name)
  if (!label) label = text((el as HTMLElement).innerText ?? el.textContent)
  return label ? label.slice(0, 80) : null
}

type Sender = (session: string, events: UsageEvent[], keepalive: boolean) => Promise<void> | void

/** Starts tracking in this tab; returns a function that stops it. */
export function startUsageTracking(send: Sender, opts: { flushEvery?: number } = {}): () => void {
  const store = window.localStorage
  let queue: UsageEvent[] = []
  let path = location.pathname
  let visibleSince: number | null = document.visibilityState === 'visible' ? Date.now() : null
  let spent = 0
  let lastActive = Date.now()
  const stamp = () => new Date().toISOString()
  // Time on the current page so far, counting only visible, active time (5 idle minutes stop the clock).
  const pause = () => { if (visibleSince !== null) { spent += Math.max(0, Math.min(Date.now(), lastActive + IDLE_AFTER) - visibleSince); visibleSince = null } }
  const touch = () => { const now = Date.now(); if (now - lastActive > IDLE_AFTER && visibleSince !== null) { pause(); visibleSince = now } lastActive = now; sessionId(store, now) }
  const resume = () => { if (visibleSince === null && document.visibilityState === 'visible') visibleSince = Date.now() }
  const pageTime = () => { pause(); if (spent >= 1000) queue.push({ kind: 'PAGE_TIME', path, ms: Math.round(spent), t: stamp() }); spent = 0; resume() }
  const flush = (keepalive = false) => { if (!queue.length) return; const batch = queue.splice(0, 100); void Promise.resolve(send(sessionId(store), batch, keepalive)).catch(() => {}) }

  queue.push({ kind: 'PAGE_VIEW', path, t: stamp() })
  const onRoute = () => {
    if (location.pathname === path) return
    pageTime(); path = location.pathname
    queue.push({ kind: 'PAGE_VIEW', path, t: stamp() }); touch()
  }
  const push = history.pushState, replace = history.replaceState
  history.pushState = function (...args: any[]) { const r = push.apply(this, args as any); onRoute(); return r }
  history.replaceState = function (...args: any[]) { const r = replace.apply(this, args as any); onRoute(); return r }
  const onClick = (e: MouseEvent) => { touch(); const label = clickLabel(e.target as Element); if (label) queue.push({ kind: 'CLICK', path, label, t: stamp() }) }
  const onVisibility = () => { if (document.visibilityState === 'hidden') { pageTime(); pause(); flush(true) } else { touch(); resume() } }
  const onLeave = () => { pageTime(); flush(true) }
  window.addEventListener('popstate', onRoute)
  document.addEventListener('click', onClick, true)
  document.addEventListener('keydown', touch, true)
  document.addEventListener('scroll', touch, { capture: true, passive: true })
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', onLeave)
  const timer = window.setInterval(() => flush(), opts.flushEvery ?? 15000)
  return () => {
    onLeave()
    history.pushState = push; history.replaceState = replace
    window.removeEventListener('popstate', onRoute)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keydown', touch, true)
    document.removeEventListener('scroll', touch, true)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', onLeave)
    window.clearInterval(timer)
  }
}

/** Sends batches straight to the log_usage function (fetch with keepalive, so the last batch survives closing the tab). */
export function restSender(url: string, key: string, token: () => string | null): Sender {
  return async (session, events, keepalive) => {
    await fetch(`${url}/rest/v1/rpc/log_usage`, {
      method: 'POST', keepalive,
      headers: { apikey: key, Authorization: `Bearer ${token() || key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_session: session, p_events: events, p_user_agent: navigator.userAgent }),
    })
  }
}
