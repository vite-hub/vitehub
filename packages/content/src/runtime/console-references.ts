/*
 * Media pathname matching for Content Console document reference scans.
 * Owns recursive field matching and Markdown link/image destination checks.
 * Does not check document permissions or mutate stored documents.
 */
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

export function usesPathname(value: unknown, pathnames: ReadonlySet<string>, found: Set<string>): void {
  if (String(value) === value) {
    if (pathnames.has(value)) found.add(value)
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) usesPathname(entry, pathnames, found)
    return
  }
  if (!isRecord(value)) return
  for (const entry of Object.values(value)) usesPathname(entry, pathnames, found)
}

export function markdownUsesPathname(body: string, pathname: string): boolean {
  for (let start = body.indexOf("]("); start !== -1; start = body.indexOf("](", start + 2)) {
    let labelIndex = start - 1
    let labelDepth = 0
    while (labelIndex >= 0) {
      if (body[labelIndex] === "\\") { labelIndex -= 2; continue }
      if (body[labelIndex] === "]") { labelDepth++; labelIndex--; continue }
      if (body[labelIndex] === "[") {
        if (labelDepth) { labelDepth--; labelIndex--; continue }
        break
      }
      labelIndex--
    }
    if (labelIndex < 0) continue
    let index = start + 2
    while (/\s/.test(body[index] ?? "")) index++
    let destination = ""
    if (body[index] === "<") {
      index++
      let closed = false
      while (index < body.length) {
        const character = body[index++]
        if (character === "\\" && index < body.length) { destination += body[index++]; continue }
        if (character === ">") { closed = true; break }
        destination += character
      }
      if (!closed) continue
    }
    else {
      let depth = 0
      while (index < body.length) {
        const character = body[index]
        if (character === "\\" && index + 1 < body.length) { destination += body[index + 1]; index += 2; continue }
        if (character === "(") { depth++; destination += character; index++; continue }
        if (character === ")") {
          if (!depth) break
          depth--; destination += character; index++; continue
        }
        if (/\s/.test(character) && !depth) break
        destination += character
        index++
      }
    }
    const exact = destination === pathname || destination.startsWith(`${pathname}?`) || destination.startsWith(`${pathname}#`)
    while (/\s/.test(body[index] ?? "")) index++
    if (body[index] === '"' || body[index] === "'") {
      const quote = body[index++]
      while (index < body.length) {
        if (body[index] === "\\") { index += 2; continue }
        if (body[index++] === quote) break
      }
      while (/\s/.test(body[index] ?? "")) index++
    }
    else if (body[index] === "(") {
      let depth = 0
      do {
        const character = body[index++]
        if (character === "\\") { index++; continue }
        if (character === "(") depth++
        else if (character === ")") depth--
      } while (index < body.length && depth)
      while (/\s/.test(body[index] ?? "")) index++
    }
    if (exact && body[index] === ")") return true
  }
  const escaped = pathname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`^\\s*\\[[^\\]]+\\]:\\s*(?:<${escaped}>|${escaped})(?:\\s+(?:["'][^"']*["']|\\([^)]*\\)))?\\s*$`, "m").test(body)
}
