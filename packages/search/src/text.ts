/** Snippets mark each matched word with these two characters. `put()` removes them from the text. */
export const MATCH_START = ""
export const MATCH_END = ""

/** A query uses its first ten words. */
export const MAX_QUERY_WORDS = 10

const maxWordLength = 500

const markers = /[]/g
const wordCharacter = /[\p{L}\p{N}\p{Co}\p{M}]/u
const markCharacter = /\p{M}/u
const fts5RemovedMarks = new Set([0x300, 0x301, 0x302, 0x303, 0x304, 0x306, 0x307, 0x308, 0x309, 0x30A, 0x30B, 0x30C, 0x30F, 0x311, 0x31B, 0x323, 0x324, 0x325, 0x326, 0x327, 0x328, 0x32D, 0x32E, 0x330, 0x331])

const asciiClass = new Uint8Array(128)
for (let code = 0x30; code <= 0x39; code++) asciiClass[code] = 1
for (let code = 0x61; code <= 0x7A; code++) asciiClass[code] = 1
for (let code = 0x41; code <= 0x5A; code++) asciiClass[code] = 2

function isLatinLetter(code: number): boolean {
  return (code >= 0xC0 && code <= 0x24F) || (code >= 0x1E00 && code <= 0x1EFF)
}

function foldLikeFts5(character: string): string {
  if (fts5RemovedMarks.has(character.codePointAt(0)!)) return ""
  const lower = character.toLowerCase()
  const first = lower.codePointAt(0)!
  const folded = (first > 0xFFFF ? lower.length === 2 : lower.length === 1) ? lower : character
  if (folded === "ς") return "σ"
  if (!isLatinLetter(folded.codePointAt(0)!)) return folded
  const [base = folded, ...marks] = folded.normalize("NFD")
  return marks.length && marks.every(mark => markCharacter.test(mark)) ? base.toLowerCase() : folded
}

function textWordsUnicode(text: string): TextWord[] {
  const cleaned = text.includes(MATCH_START) || text.includes(MATCH_END) ? text.replace(markers, " ") : text
  const normalized = cleaned.normalize("NFC")
  const length = normalized.length
  const words: TextWord[] = []
  let asciiStart = -1
  let hasUpper = false
  let raw = ""
  let folded = ""
  let index = 0
  while (index < length) {
    const code = normalized.charCodeAt(index)
    if (code < 0x80) {
      const kind = asciiClass[code]!
      if (kind !== 0) {
        if (!raw) {
          if (asciiStart === -1) {
            asciiStart = index
            hasUpper = kind === 2
          }
          else if (kind === 2) {
            hasUpper = true
          }
        }
        else {
          const ch = normalized[index]!
          raw += ch
          folded += kind === 2 ? String.fromCharCode(code + 32) : ch
        }
        index++
        continue
      }
      if (asciiStart !== -1) {
        if (index - asciiStart <= maxWordLength) {
          const word = normalized.slice(asciiStart, index)
          words.push({ text: word, folded: hasUpper ? word.toLowerCase() : word })
        }
        asciiStart = -1
        hasUpper = false
      }
      else if (folded && folded.length <= maxWordLength) {
        words.push({ text: raw, folded })
      }
      raw = ""
      folded = ""
      index++
      continue
    }
    const point = normalized.codePointAt(index)!
    const step = point > 0xFFFF ? 2 : 1
    const character = normalized.slice(index, index + step)
    if (wordCharacter.test(character)) {
      if (asciiStart !== -1) {
        raw = normalized.slice(asciiStart, index)
        folded = hasUpper ? raw.toLowerCase() : raw
        asciiStart = -1
        hasUpper = false
      }
      raw += character
      folded += foldLikeFts5(character)
    }
    else {
      if (asciiStart !== -1) {
        if (index - asciiStart <= maxWordLength) {
          const word = normalized.slice(asciiStart, index)
          words.push({ text: word, folded: hasUpper ? word.toLowerCase() : word })
        }
        asciiStart = -1
        hasUpper = false
      }
      else if (folded && folded.length <= maxWordLength) {
        words.push({ text: raw, folded })
      }
      raw = ""
      folded = ""
    }
    index += step
  }
  if (asciiStart !== -1) {
    if (length - asciiStart <= maxWordLength) {
      const word = normalized.slice(asciiStart)
      words.push({ text: word, folded: hasUpper ? word.toLowerCase() : word })
    }
  }
  else if (folded && folded.length <= maxWordLength) {
    words.push({ text: raw, folded })
  }
  return words
}

/** One word: as it is in the NFC text, and folded. */
export interface TextWord {
  text: string
  folded: string
}

/**
 * The words of `text`, in order, as SQLite's `unicode61 remove_diacritics 2 categories 'L* N* Co M*'` tokenizer reads
 * them: runs of letters, digits, and marks, in lower case, and with no accent on Latin letters. Other scripts keep their
 * marks, so `й` is not `и`, and `ガ` is not `カ`. Postgres gets its words from here, so its parser never reads user text.
 * A word longer than 500 characters is left out, because Postgres refuses long lexemes.
 */
export function textWords(text: string): TextWord[] {
  const words: TextWord[] = []
  const length = text.length
  let start = -1
  let hasUpper = false
  for (let index = 0; index < length; index++) {
    const code = text.charCodeAt(index)
    if (code > 0x7F) return textWordsUnicode(text)
    const kind = asciiClass[code]!
    if (kind !== 0) {
      if (start === -1) {
        start = index
        hasUpper = kind === 2
      }
      else if (kind === 2) {
        hasUpper = true
      }
      continue
    }
    if (start !== -1) {
      if (index - start <= maxWordLength) {
        const raw = text.slice(start, index)
        words.push({ text: raw, folded: hasUpper ? raw.toLowerCase() : raw })
      }
      start = -1
      hasUpper = false
    }
  }
  if (start !== -1 && length - start <= maxWordLength) {
    const raw = text.slice(start)
    words.push({ text: raw, folded: hasUpper ? raw.toLowerCase() : raw })
  }
  return words
}

/** The text that the index keeps for a field: in Unicode NFC form, without the snippet markers. */
export function storedText(value: string): string {
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) > 0x7F) return value.normalize("NFC").replace(markers, "")
  }
  return value
}

/** The words that a query searches for. Symbols do not count, so `"++"` has no words. */
export function queryWords(query: string): TextWord[] {
  return textWords(query).slice(0, MAX_QUERY_WORDS)
}

/** The FTS5 query: each word as it is in the query, as a quoted string, and the last one as a prefix. FTS5 folds it. */
export function sqliteMatchExpression(words: readonly TextWord[]): string {
  return words.map((word, index) => `"${word.text}"${index === words.length - 1 ? "*" : ""}`).join(" ")
}

/** The `tsquery` text: each folded word, and the last one as a prefix. */
export function postgresQuery(words: readonly TextWord[]): string {
  return words.map((word, index) => `'${word.folded}'${index === words.length - 1 ? ":*" : ""}`).join(" & ")
}

const weights = ["A", "B", "C", "D"] as const
const maxPosition = 16_383
const maxPositions = 256
const maxDocumentBytes = 1_048_575

function utf8Length(word: string): number {
  let length = 0
  for (const character of word) {
    const code = character.codePointAt(0)!
    length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return length
}

/**
 * The `tsvector` text of the fields, most important first. Each field has its weight, A to D, so `ts_rank` counts a
 * word of the first field the most. Positions run across the fields; Postgres keeps positions up to 16383, and 256
 * positions for each word. Postgres refuses a `tsvector` of more than 1048575 bytes, which counts each different word
 * and 2 bytes for each position, so the words and positions after that limit are left out.
 */
export function postgresDocument(fields: readonly string[]): string {
  const lexemes = new Map<string, { positions: string[], last: number }>()
  let position = 0
  let bytes = 0
  fields.forEach((value, field) => {
    for (const { folded: word } of textWords(value)) {
      position = Math.min(position + 1, maxPosition)
      const lexeme = lexemes.get(word)
      if (lexeme && (lexeme.last === position || lexeme.positions.length === maxPositions)) continue
      const size = (lexeme ? 0 : utf8Length(word) + 3) + 2
      if (bytes + size > maxDocumentBytes) continue
      bytes += size
      const text = `${position}${weights[field]}`
      if (!lexeme) lexemes.set(word, { positions: [text], last: position })
      else {
        lexeme.positions.push(text)
        lexeme.last = position
      }
    }
  })
  return [...lexemes].map(([word, lexeme]) => `'${word}':${lexeme.positions.join(",")}`).join(" ")
}

/**
 * The characters that the Postgres snippet folds with `translate()`, and what each becomes: the Latin letters with an
 * accent, and the final sigma. Postgres puts the text in lower case itself.
 */
export function postgresFoldTable(): { from: string, to: string } {
  let from = ""
  let to = ""
  for (const [start, end] of [[0xC0, 0x24F], [0x1E00, 0x1EFF]] as const) {
    for (let code = start; code <= end; code++) {
      const character = String.fromCodePoint(code)
      const [base = character, ...marks] = character.normalize("NFD")
      if (!marks.length || !marks.every(mark => markCharacter.test(mark))) continue
      from += character
      to += base
    }
  }
  return { from: `${from}ς`, to: `${to}σ` }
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
