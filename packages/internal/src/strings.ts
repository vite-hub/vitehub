/** Return a copy of `value` that does not reference a larger parent string. */
export function detachString(value: string): string {
  return value.length ? Buffer.from(value, "utf8").toString("utf8") : ""
}
