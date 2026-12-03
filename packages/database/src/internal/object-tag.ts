/** A value whose `Object.prototype.toString` tag is `[object Object]`. Arrays and class instances with a custom tag do not pass. */
export function hasObjectTag(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]"
}
