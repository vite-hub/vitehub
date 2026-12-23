/** Snippets mark each matched word with these two characters. `put()` removes them from the text. */
export const MATCH_START = ""
export const MATCH_END = ""

/** A query uses its first ten words. */
export const MAX_QUERY_WORDS = 10

const maxWordLength = 500

const wordPattern = /[\p{L}\p{N}\p{Co}]+/gu
const markPattern = /\p{M}+/gu
const markers = /[]/g

/** The text with no accent and in lower case. */
export function foldText(text: string): string {
  return text.normalize("NFD").replace(markPattern, "").normalize("NFC").toLowerCase()
}

/**
 * The words of `text`, without accents and in lower case, in order: runs of letters and digits, as SQLite's
 * `unicode61 remove_diacritics 2` tokenizer reads them. Postgres gets its words from here, so its parser never reads
 * user text. A word longer than 500 characters is left out, because Postgres refuses long lexemes.
 */
export function textWords(text: string): string[] {
  return (foldText(text.replace(markers, " ")).match(wordPattern) ?? []).filter(word => word.length <= maxWordLength)
}

/** The text that the index keeps for a field: in Unicode NFC form, without the snippet markers. */
export function storedText(value: string): string {
  return value.normalize("NFC").replace(markers, "")
}

/** The words that a query searches for. Symbols do not count, so `"++"` has no words. */
export function queryWords(query: string): string[] {
  return textWords(query).slice(0, MAX_QUERY_WORDS)
}

/** The FTS5 query: each word as a quoted string, and the last one as a prefix. */
export function sqliteMatchExpression(words: readonly string[]): string {
  return words.map((word, index) => `"${word}"${index === words.length - 1 ? "*" : ""}`).join(" ")
}

/** The `tsquery` text: each word, and the last one as a prefix. */
export function postgresQuery(words: readonly string[]): string {
  return words.map((word, index) => `'${word}'${index === words.length - 1 ? ":*" : ""}`).join(" & ")
}

const weights = ["A", "B", "C", "D"] as const
const maxPosition = 16_383

/**
 * The `tsvector` text of the fields, most important first. Each field has its weight, A to D, so `ts_rank` counts a
 * word of the first field the most. Positions run across the fields; Postgres keeps positions up to 16383.
 */
export function postgresDocument(fields: readonly string[]): string {
  const lexemes = new Map<string, string[]>()
  let position = 0
  fields.forEach((value, field) => {
    for (const word of textWords(value)) {
      position = Math.min(position + 1, maxPosition)
      const list = lexemes.get(word) ?? []
      list.push(`${position}${weights[field]}`)
      lexemes.set(word, list)
    }
  })
  return [...lexemes].map(([word, positions]) => `'${word}':${positions.slice(0, 256).join(",")}`).join(" ")
}

/** The characters that the Postgres snippet folds with `translate()`, and what each becomes. */
export function postgresFoldTable(): { from: string, to: string } {
  let from = ""
  let to = ""
  for (const [start, end] of [[0xC0, 0x24F], [0x1E00, 0x1EFF]] as const) {
    for (let code = start; code <= end; code++) {
      const character = String.fromCodePoint(code)
      const folded = character.normalize("NFD").replace(markPattern, "")
      if (folded.length !== 1 || folded === character) continue
      from += character
      to += folded
    }
  }
  return { from, to }
}

/** The parts of a snippet: the text between the matched words, and each matched word, in order. */
export function snippetParts(snippet: string): Array<{ text: string, match: boolean }> {
  const parts: Array<{ text: string, match: boolean }> = []
  let match = false
  let text = ""
  for (const character of snippet) {
    if (character !== MATCH_START && character !== MATCH_END) {
      text += character
      continue
    }
    if (text) parts.push({ text, match })
    text = ""
    match = character === MATCH_START
  }
  if (text) parts.push({ text, match })
  return parts
}
