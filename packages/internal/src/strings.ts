/** Return a copy of `value` that does not reference a larger parent string. */
export function detachString(value: string): string {
  return value.length ? Buffer.from(value, "utf8").toString("utf8") : ""
}

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row++) {
    const current = [row]
    for (let column = 1; column <= right.length; column++) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1
      current.push(Math.min(previous[column]! + 1, current[column - 1]! + 1, previous[column - 1]! + cost))
    }
    previous = current
  }
  return previous[right.length]!
}

/**
 * The candidate that `name` most likely misspells, such as `deploy` for `deplyo`: at most two edits away, and at most
 * half as many edits as the shorter of the two has characters. `normalize` runs on both sides before the compare.
 * Undefined when no candidate is that close, so `kv` does not suggest `keys`.
 */
export function closestName(name: string, candidates: Iterable<string>, normalize: (value: string) => string = value => value): string | undefined {
  const asked = normalize(name)
  let best: { candidate: string, distance: number } | undefined
  for (const candidate of candidates) {
    const known = normalize(candidate)
    const distance = editDistance(asked, known)
    if (distance <= Math.min(2, Math.floor(Math.min(asked.length, known.length) / 2)) && (!best || distance < best.distance)) best = { candidate, distance }
  }
  return best?.candidate
}
