export interface BoundedTextAccumulator {
  append: (text: string) => void
  value: () => string
}

export function createBoundedTextAccumulator(limit: number): BoundedTextAccumulator {
  let retained = ""
  let trimAt = limit
  return {
    append(text) {
      const detachedTail = limit === Infinity ? text : (" " + text.slice(-limit)).slice(1)
      retained += detachedTail
      if (retained.length > trimAt) {
        retained = retained.slice(-limit)
        trimAt = limit + 512
      }
    },
    value() {
      return retained.slice(-limit)
    },
  }
}
