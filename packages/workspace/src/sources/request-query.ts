/** Reads search parameters as a plain object. Repeated keys become arrays, other keys stay strings. */
export function queryFromParams(params: URLSearchParams): Record<string, unknown> | undefined {
  const query = Object.fromEntries([...new Set(params.keys())].map(key => {
    const values = params.getAll(key)
    return [key, values.length > 1 ? values : values[0]] as const
  }))
  return Object.keys(query).length ? query : undefined
}

/** Returns the query a request carries after URL conversion, so declared and requested queries compare equal. */
export function serializedQuery(query: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!query) return undefined
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    const values = Array.isArray(value) ? value : [value]
    for (const item of values) params.append(key, String(item))
  }
  return queryFromParams(params)
}
