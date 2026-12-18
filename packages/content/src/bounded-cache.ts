/**
 * A least-recently-used cache bounded by a total weight, and `memoize`, which caches a load's promise and forgets it
 * when the load rejects.
 */
export class BoundedCache<TValue> {
  #entries = new Map<string, { value: TValue, weight: number }>()
  #weight = 0
  constructor(private readonly maxWeight: number, private readonly weigh: (value: TValue) => number = () => 1) {}

  get(key: string): TValue | undefined {
    const entry = this.#entries.get(key)
    if (!entry) return
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: TValue): void {
    const previous = this.#entries.get(key)
    if (previous) {
      this.#weight -= previous.weight
      this.#entries.delete(key)
    }
    const weight = this.weigh(value)
    if (weight > this.maxWeight) return
    this.#entries.set(key, { value, weight })
    this.#weight += weight
    for (const [oldest, entry] of this.#entries) {
      if (this.#weight <= this.maxWeight) break
      this.#entries.delete(oldest)
      this.#weight -= entry.weight
    }
  }

  delete(key: string): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    this.#weight -= entry.weight
    this.#entries.delete(key)
  }
}

export function memoize<TValue>(cache: BoundedCache<Promise<TValue>>, key: string, load: () => Promise<TValue>): Promise<TValue> {
  const cached = cache.get(key)
  if (cached) return cached
  const promise = load()
  cache.set(key, promise)
  promise.catch(() => cache.delete(key))
  return promise
}
