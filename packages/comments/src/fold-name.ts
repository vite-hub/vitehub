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
  return mentionPattern([name]).test(body)
}

function mentionPattern(names: string[]) {
  const escaped = names.map(name => name.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_])@(${escaped.join("|")})(?![\\p{L}\\p{N}\\p{M}_-]|\\.[\\p{L}\\p{N}_])`, "giu")
}

/** Read the longest name at each @, then assign each written label to at most one recipient. */
export function matchMentionNames(body: string, candidates: readonly { id: string, names: readonly (string | undefined)[] }[]): Map<string, string> {
  const choices = new Map(candidates.map(({ id, names }) => [id, names.filter((name): name is string => !!name)]))
  const labels = [...new Set([...choices.values()].flat())].sort((a, b) => b.length - a.length)
  const result = new Map<string, string>()
  if (!labels.length) return result
  const written = new Set(Array.from(body.matchAll(mentionPattern(labels)), match => match[1]!.toLowerCase()))
  const owners = new Map<string, string>()
  function assign(id: string, tried: Set<string>): boolean {
    for (const name of choices.get(id) ?? []) {
      const key = name.toLowerCase()
      if (!written.has(key) || tried.has(key)) continue
      tried.add(key)
      const owner = owners.get(key)
      if (owner !== undefined && !assign(owner, tried)) continue
      owners.set(key, id)
      result.set(id, name)
      return true
    }
    return false
  }
  for (const id of choices.keys()) assign(id, new Set())
  return result
}
