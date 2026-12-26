import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatasetCache, datasetCacheKey, memoryStore, staleWhileRevalidate, type CacheStore } from './dataCache'

afterEach(() => { vi.useRealTimers() })

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('dataset cache keys', () => {
  it('separates users, guests and Supabase projects', () => {
    const url = 'https://abc.supabase.co'
    const keys = new Set([
      datasetCacheKey(url, 'user-a'),
      datasetCacheKey(url, 'user-b'),
      datasetCacheKey(url, null),
      datasetCacheKey('https://other.supabase.co', 'user-a'),
    ])
    expect(keys.size).toBe(4)
    expect(datasetCacheKey(url, undefined)).toBe(datasetCacheKey(url, null))
  })

  it('never returns one user\'s dataset for another user', async () => {
    const cache = createDatasetCache<{ owner: string }>(memoryStore())
    await cache.write(datasetCacheKey('u', 'a'), { owner: 'a' })
    expect(await cache.read(datasetCacheKey('u', 'b'))).toBeNull()
    expect((await cache.read(datasetCacheKey('u', 'a')))?.value).toEqual({ owner: 'a' })
  })
})

describe('dataset cache versioning and failures', () => {
  it('ignores entries written under another version', async () => {
    const store = memoryStore()
    await createDatasetCache(store, { version: 1 }).write('k', { leads: [1] })
    expect(await createDatasetCache(store, { version: 2 }).read('k')).toBeNull()
    expect((await createDatasetCache(store, { version: 1 }).read('k'))?.value).toEqual({ leads: [1] })
  })

  it('records when the entry was saved', async () => {
    const cache = createDatasetCache(memoryStore(), { now: () => 1234 })
    await cache.write('k', { leads: [] })
    expect((await cache.read('k'))?.savedAt).toBe(1234)
  })

  it('treats a broken or missing store as an empty cache', async () => {
    const broken: CacheStore = {
      get: async () => { throw new Error('private mode') },
      set: async () => { throw new Error('quota exceeded') },
      clear: async () => { throw new Error('blocked') },
    }
    const cache = createDatasetCache(broken)
    await expect(cache.write('k', { a: 1 })).resolves.toBeUndefined()
    await expect(cache.read('k')).resolves.toBeNull()
    await expect(cache.clear()).resolves.toBeUndefined()
    const none = createDatasetCache(null)
    await expect(none.write('k', { a: 1 })).resolves.toBeUndefined()
    await expect(none.read('k')).resolves.toBeNull()
  })

  it('clear forgets every user and cancels a pending debounced write', async () => {
    vi.useFakeTimers()
    const store = memoryStore()
    const cache = createDatasetCache(store, { debounceMs: 1000 })
    store.entries.set('other', { version: 1, savedAt: 0, value: { x: 1 } })
    void cache.write('k', { leads: [1] })
    await cache.clear()
    await vi.advanceTimersByTimeAsync(2000)
    expect(store.entries.size).toBe(0)
  })

  it('debounces bursts of writes into one save of the latest value', async () => {
    vi.useFakeTimers()
    const store = memoryStore()
    const set = vi.spyOn(store, 'set')
    const cache = createDatasetCache(store, { debounceMs: 1000 })
    void cache.write('k', { n: 1 })
    void cache.write('k', { n: 2 })
    void cache.write('k', { n: 3 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(set).toHaveBeenCalledTimes(1)
    expect((await cache.read('k'))?.value).toEqual({ n: 3 })
  })
})

describe('stale-while-revalidate', () => {
  it('shows the cached dataset first, then resolves with fresh data and caches it', async () => {
    const cache = createDatasetCache<{ v: string }>(memoryStore())
    await cache.write('k', { v: 'stale' })
    const fresh = deferred<{ v: string }>()
    const seen: string[] = []
    const result = staleWhileRevalidate({ cache, key: 'k', fetchFresh: () => fresh.promise, onStale: value => seen.push(value.v) })
    await vi.waitFor(() => expect(seen).toEqual(['stale']))
    fresh.resolve({ v: 'fresh' })
    await expect(result).resolves.toEqual({ v: 'fresh' })
    await vi.waitFor(async () => expect((await cache.read('k'))?.value).toEqual({ v: 'fresh' }))
    expect(seen).toEqual(['stale'])
  })

  it('starts the fresh fetch without waiting for the cache read', async () => {
    const slowStore = memoryStore()
    const gate = deferred<void>()
    slowStore.get = async () => { await gate.promise; return undefined }
    const fetchFresh = vi.fn(async () => ({ v: 'fresh' }))
    const result = staleWhileRevalidate({ cache: createDatasetCache(slowStore), key: 'k', fetchFresh, onStale: () => {} })
    expect(fetchFresh).toHaveBeenCalledTimes(1)
    gate.resolve()
    await expect(result).resolves.toEqual({ v: 'fresh' })
  })

  it('skips stale data when fresh data arrives first', async () => {
    const store = memoryStore()
    const cache = createDatasetCache<{ v: string }>(store)
    await cache.write('k', { v: 'stale' })
    const gate = deferred<void>()
    const get = store.get
    store.get = async key => { await gate.promise; return get(key) }
    const onStale = vi.fn()
    const result = staleWhileRevalidate({ cache, key: 'k', fetchFresh: async () => ({ v: 'fresh' }), onStale })
    await Promise.resolve()
    gate.resolve()
    await expect(result).resolves.toEqual({ v: 'fresh' })
    expect(onStale).not.toHaveBeenCalled()
  })

  it('keeps the stale data and rejects when the fresh fetch fails', async () => {
    const cache = createDatasetCache<{ v: string }>(memoryStore())
    await cache.write('k', { v: 'stale' })
    const onStale = vi.fn()
    await expect(staleWhileRevalidate({ cache, key: 'k', fetchFresh: async () => { throw new Error('offline') }, onStale })).rejects.toThrow('offline')
    expect(onStale).toHaveBeenCalledWith({ v: 'stale' }, expect.any(Number))
    expect((await cache.read('k'))?.value).toEqual({ v: 'stale' })
  })

  it('falls back to the normal fetch when the cache is empty or broken', async () => {
    const onStale = vi.fn()
    await expect(staleWhileRevalidate({ cache: createDatasetCache(null), key: 'k', fetchFresh: async () => ({ v: 'fresh' }), onStale })).resolves.toEqual({ v: 'fresh' })
    expect(onStale).not.toHaveBeenCalled()
  })

  it('does not save when persist is false', async () => {
    const store = memoryStore()
    await staleWhileRevalidate({ cache: createDatasetCache(store), key: 'k', fetchFresh: async () => ({ v: 'fresh' }), onStale: () => {}, persist: false })
    expect(store.entries.size).toBe(0)
  })
})
