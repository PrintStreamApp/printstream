/**
 * Small in-memory LRU cache with optional TTL and an optional limit on the entries' total weight.
 *
 * Disabled mode turns reads into misses and writes into no-ops so callers can
 * keep the same code path while opting out during development.
 */
export interface MemoryLruCacheOptions<Value = unknown> {
  maxEntries: number
  /** Evict the oldest entries while the total weight is above `max`. The newest entry always stays. */
  weight?: { max: number; of: (value: Value) => number }
  ttlMs?: number | null
  /** Start an entry's life again whenever it is read. Off by default: an entry then dies `ttlMs` after it was set. */
  renewOnRead?: boolean
  enabled?: boolean
  now?: () => number
}

interface MemoryLruCacheEntry<Value> {
  value: Value
  expiresAt: number | null
  weight: number
}

export class MemoryLruCache<Key, Value> {
  private readonly entries = new Map<Key, MemoryLruCacheEntry<Value>>()

  private readonly maxEntries: number

  private readonly ttlMs: number | null

  private readonly renewOnRead: boolean

  private readonly enabled: boolean

  private readonly now: () => number

  private readonly weight: MemoryLruCacheOptions<Value>['weight']

  private totalWeight = 0

  constructor(options: MemoryLruCacheOptions<Value>) {
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries))
    this.ttlMs = options.ttlMs != null ? Math.max(0, Math.trunc(options.ttlMs)) : null
    this.renewOnRead = options.renewOnRead === true
    this.enabled = options.enabled !== false
    this.now = options.now ?? Date.now
    this.weight = options.weight
  }

  get(key: Key): Value | undefined {
    if (!this.enabled) return undefined
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt != null && entry.expiresAt <= this.now()) {
      this.delete(key)
      return undefined
    }
    if (this.renewOnRead && this.ttlMs != null) entry.expiresAt = this.now() + this.ttlMs
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: Key, value: Value): void {
    if (!this.enabled) return
    this.pruneExpired()
    this.delete(key)
    const weight = this.weight?.of(value) ?? 0
    this.totalWeight += weight
    this.entries.set(key, {
      value,
      expiresAt: this.ttlMs != null ? this.now() + this.ttlMs : null,
      weight
    })
    this.pruneOverflow()
  }

  delete(key: Key): void {
    const entry = this.entries.get(key)
    if (!entry) return
    this.totalWeight -= entry.weight
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
    this.totalWeight = 0
  }

  get size(): number {
    this.pruneExpired()
    return this.entries.size
  }

  private pruneExpired(): void {
    if (this.ttlMs == null) return
    const now = this.now()
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt != null && entry.expiresAt <= now) this.delete(key)
    }
  }

  private pruneOverflow(): void {
    const isTooHeavy = () => this.weight !== undefined && this.totalWeight > this.weight.max && this.entries.size > 1
    while (this.entries.size > this.maxEntries || isTooHeavy()) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey == null) return
      this.delete(oldestKey)
    }
  }
}