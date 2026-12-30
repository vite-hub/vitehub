export function allowedTypos(word: string): number {
  return word.length < 4 ? 0 : word.length < 8 ? 1 : 2
}

let editBefore = new Uint8Array(64)
let editPrevious = new Uint8Array(64)
let editCurrent = new Uint8Array(64)

export function editDistance(left: string, right: string, max: number): number {
  const leftLen = left.length
  const rightLen = right.length
  if (Math.abs(leftLen - rightLen) > max) return max + 1
  const needed = rightLen + 2
  if (needed > editPrevious.length) {
    let size = editPrevious.length
    while (size < needed) size *= 2
    editBefore = new Uint8Array(size)
    editPrevious = new Uint8Array(size)
    editCurrent = new Uint8Array(size)
  }
  const ceiling = max + 1
  let before = editBefore
  let previous = editPrevious
  let current = editCurrent
  const initTo = Math.min(rightLen, ceiling)
  for (let j = 0; j <= initTo; j++) previous[j] = j
  for (let i = 1; i <= leftLen; i++) {
    const from = Math.max(1, i - max)
    const to = Math.min(rightLen, i + max)
    current[from - 1] = from === 1 ? i : ceiling
    let best = from === 1 ? i : ceiling
    const leftCode = left.charCodeAt(i - 1)
    const leftPrevCode = i > 1 ? left.charCodeAt(i - 2) : -1
    for (let j = from; j <= to; j++) {
      const rightCode = right.charCodeAt(j - 1)
      let value = previous[j]! + 1
      const insertion = current[j - 1]! + 1
      if (insertion < value) value = insertion
      const substitution = previous[j - 1]! + (leftCode === rightCode ? 0 : 1)
      if (substitution < value) value = substitution
      if (i > 1 && j > 1 && leftCode === right.charCodeAt(j - 2) && leftPrevCode === rightCode) {
        const transposition = before[j - 2]! + 1
        if (transposition < value) value = transposition
      }
      if (value > ceiling) value = ceiling
      current[j] = value
      if (value < best) best = value
    }
    if (best > max) return ceiling
    if (to < rightLen) current[to + 1] = ceiling
    const recycled = before
    before = previous
    previous = current
    current = recycled
  }
  return previous[rightLen]!
}

export function wordMask(word: string): number {
  let mask = 0
  for (let i = 0; i < word.length; i++) mask |= 1 << (word.charCodeAt(i) & 31)
  return mask
}

export function lowerBound(words: readonly string[], target: string): number {
  let lo = 0
  let hi = words.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (words[mid]! < target) lo = mid + 1
    else hi = mid
  }
  return lo
}
