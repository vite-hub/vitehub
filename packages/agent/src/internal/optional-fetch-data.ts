const optionalFetchDataKey = Symbol.for("vitehub.optionalFetchData")

export function markOptionalFetchData<T extends () => unknown>(fetchData: T): T {
  return Object.defineProperty(fetchData, optionalFetchDataKey, { value: true })
}

export function isOptionalFetchData(fetchData: () => unknown): boolean {
  return Reflect.get(fetchData, optionalFetchDataKey) === true
}
