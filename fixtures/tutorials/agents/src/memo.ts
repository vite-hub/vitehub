export function createMemo() {
  const values = new Map<string, unknown>()

  return <T>(key: string, create: () => T): T => {
    if (!values.has(key)) values.set(key, create())
    // SAFETY: the line above stored create()'s T under this key, and callers use one T per key.
    return values.get(key) as T
  }
}
