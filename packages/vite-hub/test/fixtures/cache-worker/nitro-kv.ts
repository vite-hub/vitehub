const items = new Map<string, unknown>()

export function useKV(base = "") {
  return {
    getItem: async (key: string) => items.get(`${base}:${key}`) ?? null,
    setItem: async (key: string, value: unknown) => void items.set(`${base}:${key}`, value),
  }
}
