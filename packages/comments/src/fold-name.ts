/** Match accents, case and dotted initials alike in the mention menu and the people directory. */
export function foldName(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/(?<!\p{L})(\p{L})\.(?: *(?=\p{L}(?:\.|$)))?/gu, "$1")
}

/** Rank a folded query by name prefix, later word or substring. Read word boundaries before folding joins initials. */
export function rankMentionName(name: string, needle: string): number {
  const folded = foldName(name)
  if (folded.startsWith(needle)) return 0
  if (!folded.includes(needle)) return -1
  for (const boundary of name.matchAll(/(?<!\S)(?=\S)|(?<=(?<![\p{L}\p{M}])\p{L}\p{M}*\.)(?=\p{L})/gu)) {
    if (boundary.index > 0 && foldName(name.slice(boundary.index)).startsWith(needle)) return 1
  }
  return 2
}

/** Literal directory searches run before foldName sees the candidates. Include both spellings of a pair of initials. */
export function nameSearchTerms(query: string): string[] {
  const match = /^(\p{L})(\p{L})(\s.*)?$/u.exec(foldName(query))
  if (!match) return [query]
  const [, first, second, rest = ""] = match
  return [...new Set([query, `${first}${second}${rest}`, `${first}.${second}.${rest}`, `${first}. ${second}.${rest}`])]
}

/** Match a complete mention token, excluding email addresses and prefixes of longer usernames. */
export function hasMention(body: string, name: string): boolean {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(^|[^\\p{L}\\p{N}\\p{M}_])@${escaped}(?![\\p{L}\\p{N}\\p{M}_-]|\\.[\\p{L}\\p{N}_])`, "iu").test(body)
}
