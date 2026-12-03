/** A request with a different URL that still carries the original runtime, context, and other host fields. */
export function requestWithUrl(request: Request, url: string): Request {
  const shadow: Record<PropertyKey, unknown> = { url, _url: undefined }
  return new Proxy(request, {
    get(target, property) {
      if (Object.hasOwn(shadow, property)) return shadow[property]
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === "function" && property !== "constructor" && !Object.hasOwn(target, property) ? value.bind(target) : value
    },
    set(target, property, value) {
      if (property === "url" || property === "_url") {
        shadow[property] = value
        return true
      }
      return Reflect.set(target, property, value, target)
    },
    has(target, property) {
      return Object.hasOwn(shadow, property) || Reflect.has(target, property)
    },
  })
}
