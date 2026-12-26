// Local cache of the last dashboard dataset, for stale-while-revalidate
// loading: the dashboard renders the last good dataset at once and swaps in
// fresh data when the live read finishes. The dataset can be several MB, so it
// lives in IndexedDB (localStorage is synchronous and capped around 5 MB).
//
// Every failure here (private mode, quota, blocked database, a value that
// cannot be cloned) is swallowed: the cache only ever makes loading faster and
// never stops the normal fetch.

// Bump when the shape of the loaded dataset changes so old caches are ignored.
export const DATA_CACHE_VERSION = 1

export type CacheStore = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  clear(): Promise<void>
}

export type CacheEntry<T> = { version: number; savedAt: number; value: T }

/** One cache entry per Supabase project and signed-in user (or anonymous guest). */
export function datasetCacheKey(supabaseUrl: string | undefined, userId: string | null | undefined): string {
  return `dataset:${supabaseUrl || 'no-supabase'}:${userId || 'guest'}`
}

/** Minimal promise wrapper over one IndexedDB object store (idb-keyval style). */
export function indexedDbStore(dbName = 'svak-intelligence-cache', storeName = 'datasets'): CacheStore | null {
  if (typeof indexedDB === 'undefined') return null
  let db: Promise<IDBDatabase> | null = null
  const open = () => {
    if (!db) {
      db = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName, 1)
        request.onupgradeneeded = () => { request.result.createObjectStore(storeName) }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error('indexeddb_blocked'))
      })
      // A failed open must not be cached forever; the next call retries.
      db.catch(() => { db = null })
    }
    return db
  }
  const run = async <T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const database = await open()
    return new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode)
      const request = action(transaction.objectStore(storeName))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error || request.error)
      transaction.onabort = () => reject(transaction.error || new Error('indexeddb_aborted'))
    })
  }
  return {
    get: key => run('readonly', store => store.get(key)),
    set: async (key, value) => { await run('readwrite', store => store.put(value, key)) },
    clear: async () => { await run('readwrite', store => store.clear()) },
  }
}

/** In-memory store, for tests and as a stand-in where IndexedDB is missing. */
export function memoryStore(): CacheStore & { entries: Map<string, unknown> } {
  const entries = new Map<string, unknown>()
  return {
    entries,
    get: async key => entries.get(key),
    set: async (key, value) => { entries.set(key, value) },
    clear: async () => { entries.clear() },
  }
}

export type DatasetCacheOptions = { version?: number; debounceMs?: number; now?: () => number }

export function createDatasetCache<T>(store: CacheStore | null, options: DatasetCacheOptions = {}) {
  const version = options.version ?? DATA_CACHE_VERSION
  const debounceMs = options.debounceMs ?? 0
  const now = options.now ?? (() => Date.now())
  let pending: ReturnType<typeof setTimeout> | undefined
  // Bumped by clear() so a write that was already scheduled or in flight
  // cannot land after a sign-out.
  let generation = 0

  async function read(key: string): Promise<CacheEntry<T> | null> {
    if (!store) return null
    try {
      const entry = await store.get(key) as CacheEntry<T> | undefined
      if (!entry || typeof entry !== 'object' || entry.version !== version || entry.value == null) return null
      return entry
    } catch {
      return null
    }
  }

  async function writeNow(key: string, value: T, writeGeneration: number) {
    if (!store || writeGeneration !== generation) return
    try {
      await store.set(key, { version, savedAt: now(), value } satisfies CacheEntry<T>)
    } catch { /* quota, private mode or an uncloneable value: skip caching */ }
  }

  /** Saves the dataset. Debounced, so bursts of realtime reloads write once. */
  function write(key: string, value: T): Promise<void> {
    if (!store) return Promise.resolve()
    const writeGeneration = generation
    if (pending) clearTimeout(pending)
    if (debounceMs <= 0) return writeNow(key, value, writeGeneration)
    return new Promise(resolve => {
      pending = setTimeout(() => { pending = undefined; writeNow(key, value, writeGeneration).then(resolve) }, debounceMs)
    })
  }

  /** Forgets every cached dataset, e.g. on sign-out. */
  async function clear(): Promise<void> {
    generation += 1
    if (pending) { clearTimeout(pending); pending = undefined }
    if (!store) return
    try { await store.clear() } catch { /* nothing cached to protect */ }
  }

  return { read, write, clear }
}

export type DatasetCache<T> = ReturnType<typeof createDatasetCache<T>>

/**
 * Stale-while-revalidate: hands the cached dataset to onStale as soon as it is
 * read (unless fresh data already arrived), fetches fresh data, caches it and
 * resolves with it. A failed fetch rejects; the stale data stays on screen.
 */
export async function staleWhileRevalidate<T>(options: {
  cache: DatasetCache<T>
  key: string
  fetchFresh: () => Promise<T>
  onStale: (value: T, savedAt: number) => void
  /** False when fetchFresh already saves its own result. */
  persist?: boolean
}): Promise<T> {
  const { cache, key, fetchFresh, onStale, persist = true } = options
  let freshArrived = false
  const fresh = fetchFresh().then(value => { freshArrived = true; return value })
  fresh.catch(() => undefined)
  const entry = await cache.read(key)
  if (entry && !freshArrived) onStale(entry.value, entry.savedAt)
  const value = await fresh
  if (persist) void cache.write(key, value)
  return value
}
