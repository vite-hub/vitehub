const uppercaseCredentialKeys = [
  "APIKEY", "ACCESSKEY", "PRIVATEKEY", "SECRETKEY", "PUBLICKEY",
  "ACCESSTOKEN", "AUTHTOKEN", "REFRESHTOKEN", "CLIENTSECRET", "SESSIONTOKEN",
  "X-API-KEY", "X-ACCESS-TOKEN", "CREDENTIAL", "CREDENTIALS", "AUTHORIZATION", "AUTH", "PASSPHRASE",
]
const uppercaseCredentialKeySet = new Set(uppercaseCredentialKeys)
const credentialAssignmentPrefix = String.raw`(?<![A-Za-z0-9-])((?:--)?["']?_*((?:[A-Z][A-Z0-9_-]*)?(?:KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE|CREDENTIALS?|AUTHORIZATION|AUTH))(?:\\*["'])?(?:\s*(?::?=|\?=|\+=|:=|:)[\t ]*|\s+))`
const unquotedCredentialValue = String.raw`(?:\\(?:[\s\S]|$)|[^\s"',;&{}<>\\])`
const credentialTextPrefilter = /:\/\/|\bph[cx]_|cookie|bearer|basic|key|secret|token|pass(?:word|phrase)|credential|auth/i
const authorizationPrefilter = /auth|cookie/i
const trailingDashPattern = /(?<![A-Za-z0-9_-])--?$/
const trailingUriSchemePattern = /\b[a-z][a-z0-9+.-]*:\/?$/i
const trailingAuthorizationHeaderPattern = /\b(?:proxy-)?authorization["']?\s*:\s*["']?[!#$%&'*+.^_`|~A-Za-z0-9-]*$/i
const trailingBearerBasicPattern = /(?:^|[\r\n])[\t "']*(?:bearer|basic)\s+[a-z]*$/i
const trailingWordPattern = /\b([A-Za-z][A-Za-z0-9_-]*)["']?\s*$/
const authorizationHeadersPattern = /\b(?:proxy-)?authorization["']?\s*:\s*(["']?)[\t ]*(?:(Bearer|Basic|Digest|Token|ApiKey|Negotiate|AWS4-HMAC-SHA256)[\t ]+)?/gi
const cookieHeadersPattern = /\b(?:set-)?cookie["']?[\t ]*:[\t ]*(["']?)/gi
const pendingCredentialSchemePattern = new RegExp(String.raw`\b(Bearer|Basic)\s+(${unquotedCredentialValue}*)$`, "i")
const unquotedCredentialSchemePattern = new RegExp(String.raw`\b(Bearer|Basic)\s+${unquotedCredentialValue}+`, "gi")
const credentialAssignmentPrefixPattern = new RegExp(credentialAssignmentPrefix, "gi")
const pendingCredentialAssignmentQuotePattern = new RegExp(`${credentialAssignmentPrefix}("(?:\\\\[\\s\\S]|[^"\\\\])*\\\\?$|'(?:\\\\[\\s\\S]|[^'\\\\])*\\\\?$)`, "i")

function isCredentialKey(key: string): boolean {
  if (/^(?:(?:max|min|num|count|limit)tokens?|tokens)$/i.test(key)) return false
  return uppercaseCredentialKeySet.has(key.toUpperCase())
    || /(?:^|[_-])(?:key|secret|token|password|passphrase|auth)$/i.test(key)
    || /[a-z0-9](?:Key|Secret|Token|Password|Passphrase|Auth|KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE|AUTH)$/.test(key)
}

const yamlBlockHeaderPattern = /^( *)(?:- +)?(?:[\w-]+|"[^"\r\n]+"|'[^'\r\n]+'):[\t ]+(?:(?:&\S+|!\S+)[\t ]+)*[|>]([1-9+-]*)[\t ]*(?:#.*)?$/
const CHAR_DOUBLE_QUOTE = 34
const CHAR_SINGLE_QUOTE = 39
const CHAR_COMMA = 44
const CHAR_HYPHEN = 45
const CHAR_GT = 62
const CHAR_LBRACKET = 91
const CHAR_BACKSLASH = 92
const CHAR_LBRACE = 123
const CHAR_PIPE = 124

function lineStartBefore(source: string, offset: number, hasLf = true, hasCr = true): number {
  if (offset <= 0 || (!hasLf && !hasCr)) return 0
  if (hasLf && !hasCr) return source.lastIndexOf("\n", offset - 1) + 1
  if (!hasLf && hasCr) return source.lastIndexOf("\r", offset - 1) + 1
  const lf = source.lastIndexOf("\n", offset - 1)
  for (let index = offset - 1; index > lf; index--) {
    if (source.charCodeAt(index) === 13) return index + 1
  }
  return lf + 1
}

function lineBefore(source: string): string {
  for (let index = source.length - 1; index >= 0; index--) {
    const ch = source.charCodeAt(index)
    if (ch === 10 || ch === 13) return source.slice(index + 1)
  }
  return source
}

function linePrefixAt(precedingText: string, source: string, offset: number): string {
  let index = offset
  while (index && isWhitespaceCode(source, index - 1)) index--
  if (source[index - 1] === '"' || source[index - 1] === "'") index--
  while (index && isWhitespaceCode(source, index - 1)) index--
  if (source[index - 1] === ":") {
    index--
    while (index && isWhitespaceCode(source, index - 1)) index--
  }
  const contextLength = ' proxy-authorization"'.length
  const prefix = index < contextLength && precedingText
    ? precedingText + source.slice(0, offset)
    : source.slice(Math.max(0, index - contextLength), offset)
  return /\b(?:proxy-)?authorization["']?\s*:\s*["']?\s*$/i.test(prefix)
    ? "Authorization: "
    : lineBefore(prefix)
}

function isWhitespaceCode(source: string, index: number): boolean {
  const ch = source.charCodeAt(index)
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 11 || ch === 12 || (ch >= 128 && /\s/.test(source[index]!))
}

function isRestOfLineBlank(source: string, offset: number): boolean {
  let index = offset
  while (index < source.length) {
    const ch = source.charCodeAt(index)
    if (ch === 32 || ch === 9) {
      index++
      continue
    }
    return ch === 10 || ch === 13
  }
  return true
}

function yamlIndentBefore(source: string, offset: number): number | undefined {
  let index = offset
  while (index > 0 && source.charCodeAt(index - 1) === 32) index--
  if (index === 0 || source.charCodeAt(index - 1) === 10 || source.charCodeAt(index - 1) === 13) {
    return offset - index
  }
  if (index < offset && source.charCodeAt(index - 1) === CHAR_HYPHEN) {
    index--
    while (index > 0 && source.charCodeAt(index - 1) === 32) index--
    if (index === 0 || source.charCodeAt(index - 1) === 10 || source.charCodeAt(index - 1) === 13) {
      return offset - index
    }
  }
  return undefined
}

function endsWithFlowDelimiter(source: string, offset: number): boolean {
  let index = offset - 1
  while (index >= 0) {
    if (isWhitespaceCode(source, index)) {
      index--
      continue
    }
    const ch = source.charCodeAt(index)
    return ch === CHAR_LBRACE || ch === CHAR_COMMA || ch === CHAR_LBRACKET
  }
  return false
}

function isNetrcPasswordContext(source: string, offset: number): boolean {
  let index = offset
  while (index > 0 && isWhitespaceCode(source, index - 1)) index--
  if (index === offset) return false
  for (let tokens = 0; tokens < 4 && index > 0; tokens++) {
    while (index > 0 && !isWhitespaceCode(source, index - 1)) index--
    if (tokens < 3) {
      while (index > 0 && isWhitespaceCode(source, index - 1)) index--
    }
  }
  const start = index > 0 ? index - 1 : 0
  return /(?:^|\s)(?:machine\s+\S+|default)(?:\s+login\s+\S+)?\s+$/i.test(source.slice(start, offset))
}

interface YamlBlockState {
  explicit: string | undefined
  indent: number
  isLastLine: boolean
  parent: number
}

class YamlBlockScanner {
  readonly enabled: boolean
  readonly hasCr: boolean
  readonly hasLf: boolean
  private readonly source: string
  private block: YamlBlockState | undefined
  private pos = 0

  constructor(source: string) {
    this.source = source
    this.enabled = source.includes("|") || source.includes(">")
    this.hasLf = source.includes("\n")
    this.hasCr = source.includes("\r")
  }

  indentAt(lineStart: number): number | undefined {
    if (!this.enabled) return undefined
    while (this.pos < lineStart) {
      let end = this.pos
      while (end < lineStart) {
        const ch = this.source.charCodeAt(end)
        if (ch === 10 || ch === 13) break
        end++
      }
      this.processLine(this.pos, end, false)
      if (end < lineStart) {
        if (this.source.charCodeAt(end) === 13 && end + 1 < lineStart && this.source.charCodeAt(end + 1) === 10) {
          this.pos = end + 2
        }
        else {
          this.pos = end + 1
        }
      }
      else {
        this.pos = end
      }
    }
    return this.block?.indent
  }

  scanAll(): { header: string, indent: number } | undefined {
    if (!this.enabled) return undefined
    const length = this.source.length
    while (this.pos <= length) {
      let end = this.pos
      while (end < length) {
        const ch = this.source.charCodeAt(end)
        if (ch === 10 || ch === 13) break
        end++
      }
      const isLast = end === length
      this.processLine(this.pos, end, isLast)
      if (isLast) break
      if (this.source.charCodeAt(end) === 13 && end + 1 < length && this.source.charCodeAt(end + 1) === 10) {
        this.pos = end + 2
      }
      else {
        this.pos = end + 1
      }
    }
    if (!this.block) return undefined
    return {
      header: `${" ".repeat(this.block.parent)}x: |${this.block.explicit ?? ""}${this.block.isLastLine ? "" : "\n"}`,
      indent: this.block.indent,
    }
  }

  private processLine(start: number, end: number, isLastLine: boolean): void {
    let index = start
    while (index < end && this.source.charCodeAt(index) === 32) index++
    const spaces = index - start
    let cursor = index
    while (cursor < end) {
      const ch = this.source.charCodeAt(cursor)
      if (ch === 32 || ch === 9 || ch === 11 || ch === 12) {
        cursor++
        continue
      }
      if (ch < 128) break
      if (!/\s/.test(this.source[cursor]!)) break
      cursor++
    }
    if (cursor === end) return
    if (this.block && spaces >= this.block.indent) return
    this.block = undefined
    let hasIndicator = false
    for (let j = cursor; j < end; j++) {
      const ch = this.source.charCodeAt(j)
      if (ch === CHAR_PIPE || ch === CHAR_GT) {
        hasIndicator = true
        break
      }
    }
    if (!hasIndicator) return
    const line = this.source.slice(start, end)
    const header = yamlBlockHeaderPattern.exec(line)
    if (!header) return
    const parent = /^ *- +/.exec(line)?.[0].length ?? header[1]!.length
    const explicit = /[1-9]/.exec(header[2]!)?.[0]
    const indent = parent + (explicit ? Number(explicit) : 1)
    this.block = { explicit, indent, isLastLine, parent }
  }
}

function yamlBlockContext(value: string): { header: string, indent: number } | undefined {
  return new YamlBlockScanner(value).scanAll()
}

function isCredentialAssignmentAt(
  key: string,
  prefix: string,
  source: string,
  offset: number,
  scanner?: YamlBlockScanner,
): boolean {
  const cli = prefix.startsWith("--")
  if (!isCredentialKey(key)) return false
  if (cli && /^key$/i.test(key)) return false
  if (!/[:=]\s*$/.test(prefix)) {
    return cli || (/^password$/i.test(key) && isNetrcPasswordContext(source, offset))
  }
  if (!prefix.trimEnd().endsWith(":")) return true
  if (/^(?:proxy-)?authorization$/i.test(key)) return false
  if (/^(?:key|token)$/i.test(key)) return false
  if (scanner ? scanner.enabled : (source.includes("|") || source.includes(">"))) {
    const activeScanner = scanner ?? new YamlBlockScanner(source)
    const lineStart = lineStartBefore(source, offset, activeScanner.hasLf, activeScanner.hasCr)
    const blockIndent = activeScanner.indentAt(lineStart)
    if (blockIndent !== undefined) {
      let spaces = 0
      while (lineStart + spaces < offset && source.charCodeAt(lineStart + spaces) === 32) spaces++
      if (spaces >= blockIndent) return false
    }
  }
  if (/^(?:password|secret)$/i.test(key)) {
    return /["']\s*:\s*$/.test(prefix)
      || yamlIndentBefore(source, offset) !== undefined
      || endsWithFlowDelimiter(source, offset)
  }
  return true
}

function isCredentialScheme(scheme: string, prefix: string, token = ""): boolean {
  return scheme === "Bearer" || scheme === "Basic"
    || /(?:^|[\r\n])[\t "']*$/.test(prefix) && /[^a-z]/i.test(token)
    || /\b(?:proxy-)?authorization["']?\s*:\s*["']?\s*$/i.test(prefix)
}

export function pendingCredentialScheme(value: string, precedingText = ""): "scheme" | "unquoted" | undefined {
  const match = pendingCredentialSchemePattern.exec(value)
  if (!match || !isCredentialScheme(match[1]!, precedingText + value.slice(0, match.index), match[2]!)) return
  return match[2] ? "unquoted" : "scheme"
}

function pendingAuthorizationHeaderTail(tail: string): string | undefined {
  const match = /["']?\b([A-Za-z-]+)["']?\s*:?\s*["']?$/.exec(tail)
  if (!match) return
  const name = match[1]!.toUpperCase()
  return ["AUTHORIZATION", "PROXY-AUTHORIZATION", "COOKIE", "SET-COOKIE"].some(header => header.startsWith(name)) ? match[0] : undefined
}

export function pendingCredentialUri(value: string): { start: number, prefix: string } | undefined {
  const match = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/\\?#@"<>]*$/i.exec(value)
  return match ? { start: match.index, prefix: match[1]! } : undefined
}

function pendingCompoundAssignmentTail(tail: string): string | undefined {
  if (!tail.includes("?") && !tail.includes("+")) return
  const match = /(?<![A-Za-z0-9-])(?:--)?["']?_*([A-Za-z][A-Za-z0-9_-]*)["']?[\t ]*[?+][\t ]*$/.exec(tail)
  return match && isCredentialKey(match[1]!) ? match[0] : undefined
}

export function pendingCredentialTextSuffix(value: string): string | undefined {
  const tail = value.slice(-128)
  const scheme = /(?:^|[\r\n])[\t "']*((?:bearer|basic)\s+[a-z]*)$/i.exec(value)
  if (scheme) return scheme[1]
  return /\b[a-z][a-z0-9+.-]*:\/?$/i.exec(tail)?.[0]
    ?? /(?<![A-Za-z0-9_-])--[A-Za-z][A-Za-z0-9_-]*["']?\s*$/.exec(tail)?.[0]
    ?? /(?<![A-Za-z0-9_-])--?$/.exec(tail)?.[0]
    ?? /["']?\b(?:proxy-)?authorization["']?\s*:\s*["']?[!#$%&'*+.^_`|~A-Za-z0-9-]*$/i.exec(tail)?.[0]
    ?? pendingAuthorizationHeaderTail(tail)
    ?? pendingCompoundAssignmentTail(tail)
    ?? /(?<![A-Za-z0-9-])(?:--)?["']?_*[A-Za-z][A-Za-z0-9_-]*["']?\s*$/.exec(tail)?.[0]
}

export interface AuthorizationState {
  escaped: boolean
  quote?: string
  outerQuote?: string
  cookie?: boolean
}

export function consumeAuthorization(value: string, state: AuthorizationState, startOffset = 0): number {
  for (let index = startOffset; index < value.length; index++) {
    const character = value[index]!
    if (state.escaped) state.escaped = false
    else if (character === "\\") state.escaped = true
    else if (state.quote) {
      if (character === state.quote) delete state.quote
    }
    else if (character === state.outerQuote || (state.cookie ? /[\r\n<>}]/ : /[\r\n;&<>}]/).test(character)) return index - startOffset
    else if (character === '"' || character === "'") state.quote = character
  }
  return value.length - startOffset
}

function* authorizationValues(value: string) {
  if (!authorizationPrefilter.test(value)) return
  const matches = [...value.matchAll(authorizationHeadersPattern), ...value.matchAll(cookieHeadersPattern)].sort((left, right) => left.index - right.index)
  for (const match of matches) {
    if (/^(Bearer|Basic)$/i.test(match[2]!)) continue
    const start = match.index + match[0].length
    if (/:\s*[\r\n]/.test(match[0])) {
      const afterColon = match.index + match[0].indexOf(":") + 1
      const continuation = value.slice(afterColon).trimStart()
      if (/^(?:-[\t ]+)*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[\w.-]+)[\t ]*:/.test(continuation)) continue
      if (!continuation) continue
    }
    const state: AuthorizationState = { escaped: false, ...(/^(?:set-)?cookie/i.test(match[0]) ? { cookie: true } : {}), ...(match[1] ? { outerQuote: match[1] } : {}) }
    const length = consumeAuthorization(value, state, start)
    yield { start, length, state, scheme: match[2] }
  }
}

export function pendingAuthorizationState(value: string): AuthorizationState | undefined {
  for (const entry of authorizationValues(value)) {
    if (entry.start + entry.length !== value.length) continue
    const content = value.slice(entry.start)
    if (!entry.state.cookie && !entry.scheme && content.length < 64 && /^[!#$%&'*+.^_`|~A-Za-z0-9-]*$/.test(content)) continue
    return entry.state
  }
}

function redactAuthorizationHeaders(value: string): string {
  let result = ""
  let offset = 0
  for (const entry of authorizationValues(value)) {
    if (entry.start < offset) continue
    result += value.slice(offset, entry.start) + "[REDACTED]"
    offset = entry.start + entry.length
  }
  return result + value.slice(offset)
}

export function redactCredentialText(value: string, precedingText = ""): string {
  if (!credentialTextPrefilter.test(value)) return value
  const redacted = redactAuthorizationHeaders(value)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/\\?#@"<>]+@/gi, "$1[REDACTED]@")
    .replace(/\bph[cx]_[A-Za-z0-9_-]+\b/g, "[REDACTED]")
    .replace(/(\bproject\b[^\r\n]{0,160}?\btoken["']?\s*:\s*)("(?:\\[\s\S]|[^"\\])*"?|'(?:\\[\s\S]|[^'\\])*'?|[^\s"',;&{}<>()]+)/gi, (_match, prefix: string, token: string) => {
      const quote = /^["']/.test(token) ? token[0]! : ""
      const closed = quote && token.length > 1 && token.endsWith(quote) && !/(?:^|[^\\])(?:\\\\)*\\["']$/.test(token)
      return `${prefix}${quote}[REDACTED]${closed ? quote : ""}`
    })
    .replace(/\b(Bearer|Basic)\s+("(?:\\[\s\S]|[^"\\])*"?|'(?:\\[\s\S]|[^'\\])*'?)/gi, (match, scheme: string, quoted: string, offset: number, source: string) => {
      if (!isCredentialScheme(scheme, linePrefixAt(precedingText, source, offset), quoted)) return match
      const quote = quoted[0]!
      const closed = quoted.length > 1 && quoted.endsWith(quote) && !/(?:^|[^\\])(?:\\\\)*\\["']$/.test(quoted)
      return `${scheme} ${quote}[REDACTED]${closed ? quote : ""}`
    })
    .replace(unquotedCredentialSchemePattern, (match, scheme: string, offset: number, source: string) => {
      const prefix = linePrefixAt(precedingText, source, offset)
      return (isCredentialScheme(scheme, prefix, match.slice(scheme.length).trim()) || (/^[\t "']*$/.test(prefix) && isRestOfLineBlank(source, offset + match.length)))
        ? `${scheme} [REDACTED]`
        : match
    })

  return redactCredentialAssignments(redacted, precedingText)
}

export interface CredentialAssignmentState {
  escaped: boolean
  started: boolean
  quote?: string
  nesting?: number
  backtick?: boolean
  processSubstitution?: boolean
  serialized?: boolean
  serializedQuote?: { delimiter: string, slashes: number }
  yamlFlow?: boolean
  yamlFlowDepth?: number
  yamlFlowQuote?: string
  yamlFlowEscaped?: boolean
  yamlIndent?: number
  yamlPlain?: { whitespace: boolean, line?: boolean, spaces?: number, pending?: string }
  yamlProperty?: boolean
  yaml?: { header: boolean, modifiers: boolean, indent?: number, line: boolean, spaces: number, whitespace: string }
}

function assignmentStateAt(source: string, offset: number, prefix: string): CredentialAssignmentState {
  const isColon = prefix.trimEnd().endsWith(":")
  const yamlIndent = isColon ? yamlIndentBefore(source, offset) : undefined
  const yamlFlow = isColon && endsWithFlowDelimiter(source, offset)
  return { escaped: false, started: false, ...(/\\+["']\s*:/.test(prefix) ? { serialized: true } : {}), ...(yamlFlow ? { yamlFlow } : {}), ...(yamlIndent === undefined ? {} : { yamlIndent }) }
}

function leadingAssignmentQuote(value: string, start: number, serialized: boolean | undefined): string {
  let index = start
  if (serialized) {
    while (index < value.length && value.charCodeAt(index) === CHAR_BACKSLASH) index++
  }
  if (index < value.length) {
    const ch = value.charCodeAt(index)
    if (ch === CHAR_DOUBLE_QUOTE || ch === CHAR_SINGLE_QUOTE) return value.slice(start, index + 1)
  }
  return ""
}

function redactCredentialAssignments(value: string, precedingText: string): string {
  const source = precedingText ? precedingText + value : value
  const baseOffset = precedingText.length
  const scanner = new YamlBlockScanner(source)
  let result = ""
  let offset = 0
  for (const match of value.matchAll(credentialAssignmentPrefixPattern)) {
    const matchOffset = baseOffset + match.index
    if (match.index < offset || !isCredentialAssignmentAt(match[2]!, match[1]!, source, matchOffset, scanner)) continue
    const start = match.index + match[0].length
    if (start >= value.length) continue
    const state = assignmentStateAt(source, matchOffset, match[1]!)
    const length = consumeCredentialAssignment(value, state, start)
    if (!length) continue
    const quote = leadingAssignmentQuote(value, start, state.serialized)
    result += value.slice(offset, start) + quote + "[REDACTED]" + (quote && !state.quote && !state.serializedQuote ? quote : "")
    const end = start + length
    if (state.yamlPlain && value[end] === "#") result += " "
    if (state.yamlPlain && end < value.length) result += state.yamlPlain.pending ?? ""
    if (state.yaml && end < value.length) result += state.yaml.whitespace
    offset = end
  }
  return result + value.slice(offset)
}

export function consumeCredentialAssignment(value: string, state: CredentialAssignmentState, startOffset = 0): number {
  let start = startOffset
  if (!state.started && state.serialized) {
    let slashEnd = startOffset
    while (slashEnd < value.length && value.charCodeAt(slashEnd) === CHAR_BACKSLASH) slashEnd++
    if (slashEnd > startOffset && slashEnd < value.length) {
      const quoteChar = value[slashEnd]!
      if (quoteChar === '"' || quoteChar === "'") {
        const delimiter = value.slice(startOffset, slashEnd + 1)
        state.serializedQuote = { delimiter, slashes: 0 }
        state.started = true
        start = slashEnd + 1
      }
    }
  }
  for (let index = start; index < value.length; index++) {
    const character = value[index]!
    if (state.serializedQuote) {
      const quoted = state.serializedQuote
      if (character === "\\") quoted.slashes++
      else {
        if (character === quoted.delimiter.at(-1) && quoted.slashes === quoted.delimiter.length - 1) {
          delete state.serializedQuote
          return index + 1 - startOffset
        }
        quoted.slashes = 0
      }
      continue
    }
    if (state.yamlProperty) {
      if (!/\s/.test(character)) continue
      delete state.yamlProperty
    }
    if (!state.started && /[\r\n#]/.test(character)) return index - startOffset
    if (!state.started && /\s/.test(character)) continue
    if (!state.started && state.yamlIndent !== undefined && (character === "&" || character === "!")) {
      state.yamlProperty = true
      continue
    }
    if (!state.started && state.yamlIndent !== undefined && (character === "|" || character === ">")) {
      state.yaml = { header: true, modifiers: true, line: false, spaces: 0, whitespace: "" }
    }
    if (!state.started && (state.yamlIndent !== undefined || state.yamlFlow) && !state.yaml && character !== '"' && character !== "'") {
      state.yamlPlain = { whitespace: false }
    }
    state.started = true
    if (state.yamlPlain) {
      const plain = state.yamlPlain
      if (!state.yamlFlow && plain.line) {
        if (character === " " || character === "\r" || character === "\n") {
          plain.pending = ((plain.pending ?? "") + character).slice(-4096)
          plain.spaces = /[\r\n]/.test(character) ? 0 : Math.min(state.yamlIndent! + 1, (plain.spaces ?? 0) + (character === " " ? 1 : 0))
          continue
        }
        if ((plain.spaces ?? 0) <= state.yamlIndent!) return index - startOffset
        plain.line = false
        plain.pending = ""
      }
      if (!state.yamlFlow && /[\r\n]/.test(character)) {
        plain.line = true
        plain.spaces = 0
        plain.pending = character
        continue
      }
      if (state.yamlFlow) {
        if (state.yamlFlowQuote) {
          if (state.yamlFlowEscaped) state.yamlFlowEscaped = false
          else if (character === "\\" && state.yamlFlowQuote === '"') state.yamlFlowEscaped = true
          else if (character === state.yamlFlowQuote) delete state.yamlFlowQuote
          continue
        }
        if ((state.yamlFlowDepth ?? 0) > 0 && (character === '"' || character === "'")) {
          state.yamlFlowQuote = character
          continue
        }
        if (character === "[" || character === "{") {
          state.yamlFlowDepth = (state.yamlFlowDepth ?? 0) + 1
          continue
        }
        if ((state.yamlFlowDepth ?? 0) > 0) {
          if (character === "]" || character === "}") state.yamlFlowDepth!--
          continue
        }
      }
      if ((state.yamlFlow && /[,}\]]/.test(character)) || /[\r\n]/.test(character) || (character === "#" && state.yamlPlain.whitespace)) return index - startOffset
      state.yamlPlain.whitespace = /[\t ]/.test(character)
      continue
    }
    if (state.yaml) {
      const yaml = state.yaml
      if (yaml.header) {
        if (!/[|>+1-9-]/.test(character)) yaml.modifiers = false
        if (yaml.modifiers && /[1-9]/.test(character)) yaml.indent = state.yamlIndent! + Number(character)
        if (/[\r\n]/.test(character)) {
          yaml.header = false
          yaml.line = true
          yaml.whitespace = character
        }
      }
      else if (/[\r\n]/.test(character)) {
        yaml.line = true
        yaml.whitespace = character === "\n" && yaml.whitespace === "\r" ? "\r\n" : character
        yaml.spaces = 0
      }
      else if (yaml.line) {
        if (character === " ") yaml.spaces++
        else {
          const indent = yaml.spaces
          if (indent < (yaml.indent ?? state.yamlIndent! + 1)) {
            yaml.whitespace += " ".repeat(indent)
            return index - startOffset
          }
          yaml.indent ??= indent
          yaml.line = false
          yaml.whitespace = ""
        }
      }
      continue
    }
    if (state.processSubstitution) {
      delete state.processSubstitution
      if (character !== "(") return index - startOffset
    }
    if (state.escaped) state.escaped = false
    else if (character === "\\" && state.quote !== "'") state.escaped = true
    else if (state.backtick) {
      if (character === "`") delete state.backtick
    }
    else if (state.quote) {
      if (character === state.quote) delete state.quote
    }
    else if (character === "`") state.backtick = true
    else if (character === '"' || character === "'") state.quote = character
    else if (character === "(" || character === "{" || character === "[") state.nesting = (state.nesting ?? 0) + 1
    else if (state.nesting && (character === ")" || character === "}" || character === "]")) state.nesting--
    else if ((character === "<" || character === ">") && (value[index + 1] === "(" || index + 1 === value.length)) state.processSubstitution = true
    else if (!state.nesting && /[\s,;&{}<>]/.test(character)) return index - startOffset
  }
  return value.length - startOffset
}

export function pendingCredentialAssignmentState(value: string, precedingText = ""): CredentialAssignmentState | undefined {
  const source = precedingText ? precedingText + value : value
  const baseOffset = precedingText.length
  const scanner = new YamlBlockScanner(source)
  for (const match of value.matchAll(credentialAssignmentPrefixPattern)) {
    const matchOffset = baseOffset + match.index
    if (!isCredentialAssignmentAt(match[2]!, match[1]!, source, matchOffset, scanner)) continue
    const start = match.index + match[0].length
    const state = assignmentStateAt(source, matchOffset, match[1]!)
    if (consumeCredentialAssignment(value, state, start) === value.length - start) return state
  }
}

export function pendingCredentialAssignment(value: string, precedingText = ""): "assignment" | "unquoted" | undefined {
  const state = pendingCredentialAssignmentState(value, precedingText)
  return state ? state.started ? "unquoted" : "assignment" : undefined
}

export function credentialTextMayContinue(value: string, precedingText = ""): boolean {
  const tail = value.slice(-128)
  if (pendingCompoundAssignmentTail(tail)) return true
  if (value.includes(":") && (pendingCredentialUri(value) || trailingUriSchemePattern.test(tail))) return true
  const mayHaveCredential = credentialTextPrefilter.test(value)
  if (mayHaveCredential) {
    if (pendingAuthorizationState(value)) return true
    if (trailingAuthorizationHeaderPattern.test(value)) return true
  }
  if (value.endsWith("-") && trailingDashPattern.test(tail)) return true
  if (pendingAuthorizationHeaderTail(tail)) return true
  if (mayHaveCredential) {
    if (pendingCredentialQuote(value, precedingText)) return true
    if (pendingCredentialScheme(value, precedingText)) return true
  }
  if ((precedingText.length > 0 || mayHaveCredential) && trailingBearerBasicPattern.test(precedingText + value)) return true
  if (mayHaveCredential && pendingCredentialAssignment(value, precedingText)) return true
  const trailingWord = trailingWordPattern.exec(tail)?.[1]
  if (!trailingWord) return false
  const normalized = trailingWord.toUpperCase()
  const finalSegment = trailingWord.split(/[_-]|(?<=[a-z0-9])(?=[A-Z])/).at(-1)?.toUpperCase() ?? ""
  return isCredentialKey(trailingWord)
    || uppercaseCredentialKeys.some(key => key.startsWith(normalized))
    || ["BEARER", "BASIC"].some(marker => marker.startsWith(normalized))
    || ["KEY", "SECRET", "TOKEN", "PASSWORD", "PASSPHRASE", "AUTH"].some(marker => marker.startsWith(finalSegment))
}

export function pendingCredentialQuote(value: string, precedingText = ""): string | undefined {
  const scheme = /\b(Bearer|Basic)\s+("(?:\\[\s\S]|[^"\\])*\\?$|'(?:\\[\s\S]|[^'\\])*\\?$)/i.exec(value)
  if (scheme && isCredentialScheme(scheme[1]!, linePrefixAt(precedingText, value, scheme.index), scheme[2]!)) return scheme[2]?.[0]
  const assignment = pendingCredentialAssignmentQuotePattern.exec(value)
  if (!assignment) return undefined
  const source = precedingText ? precedingText + value : value
  return isCredentialAssignmentAt(assignment[2]!, assignment[1]!, source, precedingText.length + assignment.index) ? assignment[3]?.[0] : undefined
}

export function credentialTextLineContext(value: string): string {
  const lastLine = lineBefore(value)
  const block = yamlBlockContext(value)
  if (block && !block.header.endsWith("\n")) return block.header
  if (block) return block.header + (/^ *$/.test(lastLine) ? lastLine : `${/^ */.exec(lastLine)![0]}x `)
  const authorizationHeader = linePrefixAt("", value, value.length) === "Authorization: "
  if (/[{,[]\s*$/.test(lastLine)) return lastLine.trimEnd().slice(-1) + " "
  if (authorizationHeader && /^[\t ]*$/.test(lastLine)) return "Authorization:\n" + lastLine
  return authorizationHeader ? "Authorization: " : /^(?:[\t "']*| *- +)$/.test(lastLine) ? lastLine : "x "
}
