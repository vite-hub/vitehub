/** Match accents, case and dotted initials alike in the mention menu and the people directory. */
export function foldName(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/(?<!\p{L})(\p{L})\.(?: *(?=\p{L}(?:\.|$)))?/gu, "$1")
}

/** Literal directory searches run before foldName sees the candidates. Include both spellings of a pair of initials. */
export function nameSearchTerms(query: string): string[] {
  const match = /^(\p{L})(\p{L})(\s.*)?$/u.exec(foldName(query))
  if (!match) return [query]
  const [, first, second, rest = ""] = match
  return [...new Set([query, `${first}${second}${rest}`, `${first}.${second}.${rest}`, `${first}. ${second}.${rest}`])]
}
