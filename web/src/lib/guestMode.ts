// Guest mode: look around and use every screen, but nothing is saved.
// While it is on, the Supabase client's insert / update / upsert / delete
// calls never reach the database. They resolve at once with a local copy of
// what would have been written (so the screen still updates), and listeners
// are told so the page can say "not saved". Reads work as normal. The database
// blocks guest writes too (is_guest() policies); this keeps the page from
// showing errors for them.

const WRITES = new Set(['insert', 'update', 'upsert', 'delete'])
let guest = false
const listeners = new Set<(table: string) => void>()

export const isGuestMode = () => guest
export function setGuestMode(on: boolean) { guest = on }
export function onNotSaved(listener: (table: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `guest-${Date.now()}-${Math.random().toString(36).slice(2)}`)

export function guestResult(payload: unknown, single: boolean) {
  const rows = (Array.isArray(payload) ? payload : payload && typeof payload === 'object' ? [payload] : [])
    .map(row => ({ id: newId(), created_at: new Date().toISOString(), ...(row as object) }))
  return { data: single ? rows[0] ?? null : rows, error: null, count: rows.length, status: 200, statusText: 'Not saved (guest mode)' }
}

/** A stand-in query: any chained filter (.eq, .select, …) returns itself; awaiting it gives guestResult. */
export function unsavedQuery(payload: unknown): any {
  let single = false
  const settle = () => Promise.resolve(guestResult(payload, single))
  const query: any = new Proxy(function () {}, {
    get(_target, key) {
      if (key === 'then') return (ok: any, fail: any) => settle().then(ok, fail)
      if (key === 'catch') return (fail: any) => settle().catch(fail)
      if (key === 'finally') return (done: any) => settle().finally(done)
      if (key === 'single' || key === 'maybeSingle') return () => { single = true; return query }
      return () => query
    },
    apply: () => query,
  })
  return query
}

/** Wrap a Supabase client so writes are skipped while guest mode is on. */
export function guardWrites<T extends { from: (table: string) => any }>(client: T): T {
  return new Proxy(client, {
    get(target, key, receiver) {
      if (key !== 'from') return Reflect.get(target, key, receiver)
      return (table: string) => {
        const builder = target.from(table)
        return new Proxy(builder, {
          get(b, method) {
            if (guest && typeof method === 'string' && WRITES.has(method)) {
              return (payload?: unknown) => { listeners.forEach(fn => fn(table)); return unsavedQuery(method === 'delete' ? null : payload) }
            }
            const value = Reflect.get(b, method)
            return typeof value === 'function' ? value.bind(b) : value
          },
        })
      }
    },
  })
}
