/**
 * Serialize writes to each media hash or crop reference in one store.
 * Independent indexes can change concurrently.
 */
export function createMediaIndexLock() {
  const indexLocks = new Map<string, Promise<void>>()

  async function withIndexLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = indexLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    indexLocks.set(key, tail)
    await previous
    try {
      return await operation()
    }
    finally {
      release()
      if (indexLocks.get(key) === tail) indexLocks.delete(key)
    }
  }

  return withIndexLock
}
