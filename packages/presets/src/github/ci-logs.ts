import * as v from "valibot"
import { presetsErrorDiagnostics } from "../error-diagnostics.ts"

const compactLimit = 4_000_000
const maxRangeLines = 1000

/**
 * Strips color codes, raw or in the visible `^[` form, and fetch branch listings, then keeps the tail.
 * Joining the prefix and tail lets V8 release the original log while the tail is cached.
 */
export function compactCiLog(log: string, limit: number = compactLimit): string {
  // eslint-disable-next-line no-control-regex -- color codes start with the ESC control character.
  const plain = log.replace(/(?:\x1b|\^\[)\[[0-9;?]*[ -/]*[@-~]/g, "")
  const compact = plain.includes("* [new ") ? plain.split("\n").filter(line => !/\s\* \[new (?:branch|tag)\]\s/.test(line)).join("\n") : plain
  if (compact.length <= limit) return compact
  const cutoff = compact.length - limit
  const nextLine = compact.indexOf("\n", cutoff - 1) + 1
  let start = nextLine && compact.slice(nextLine).trim() ? nextLine : cutoff
  if ((compact.codePointAt(start - 1) ?? 0) > 0xFFFF) start++
  let omitted = 0
  for (let n = compact.indexOf("\n"); n !== -1 && n < start; n = compact.indexOf("\n", n + 1)) omitted++
  const partial = compact[start - 1] !== "\n" && start < compact.length
  return [`[${omitted} earlier log lines omitted]\n${partial ? "…" : ""}`, compact.slice(start)].join("")
}

function countLines(log: string): number {
  let total = 1
  for (let i = log.indexOf("\n"); i !== -1; i = log.indexOf("\n", i + 1)) total++
  return total
}

/** Bound log context explicitly; the full fetched log remains in the local cache. */
export function diagnosticExcerpt(log: string, limit: number = 16_000, failedSteps: string[] = []): { excerpt: string, complete: boolean, totalLines: number, includedLineRanges: number[][], partialLines: number[] } {
  if (limit === 0 && log) return { excerpt: "", complete: false, totalLines: countLines(log), includedLineRanges: [], partialLines: [] }
  const lines = log.split("\n")
  if (log.length <= limit) return { excerpt: log, complete: true, totalLines: lines.length, includedLineRanges: [[1, lines.length]], partialLines: [] }
  const selected = new Map<number, string>(), included: number[] = [], partialLines: number[] = []
  let remaining = Math.max(0, limit)
  const select = (n: number) => {
    const line = lines[n]!, content = line.slice(0, remaining)
    selected.set(n + 1, content); included.push(n + 1); remaining -= content.length + 1
    if (content.length < line.length) partialLines.push(n + 1)
  }
  for (let n = lines.length - 1; n >= 0 && remaining > 0; n--) {
    const line = lines[n]!
    if (/##\[error\]|\berror(?:\s|:|\[)|\bFAIL(?:ED)?\b|TypeError|AssertionError|exit code [1-9]|ELIFECYCLE|ERR_/i.test(line)
      || failedSteps.some(step => step && line.includes(step))) select(n)
  }
  if (!selected.size) {
    for (let n = lines.length - 1; n >= Math.max(0, lines.length - 80) && remaining > 0; n--) select(n)
  } else if (remaining > 0) {
    for (const line of included.slice()) {
      if (remaining <= 0) break
      for (let n = Math.min(lines.length, line + 5); n >= Math.max(1, line - 4) && remaining > 0; n--) {
        if (!selected.has(n)) select(n - 1)
      }
    }
  }
  included.sort((a, b) => a - b)
  const chunks = included.map(lineNumber => selected.get(lineNumber)!)
  const includedLineRanges: number[][] = []
  for (const n of included) {
    const last = includedLineRanges.at(-1)
    if (last && last[1] === n - 1) last[1] = n
    else includedLineRanges.push([n, n])
  }
  return { excerpt: chunks.join("\n"), complete: false, totalLines: lines.length, includedLineRanges, partialLines }
}

/** Lines of a compacted log: the last `tailLines`, or `startLine` through `endLine` (at most 1000). */
export interface CheckLogSelection {
  startLine?: number
  endLine?: number
  tailLines?: number
}

const line = v.pipe(v.number(), v.integer(), v.minValue(1))
const selectionSchema = v.pipe(
  v.object({ startLine: v.optional(line), endLine: v.optional(line), tailLines: v.optional(v.pipe(line, v.maxValue(maxRangeLines))) }),
  v.check(input => input.tailLines === undefined || input.startLine === undefined && input.endLine === undefined, "Choose tailLines or startLine/endLine."),
  v.check(input => input.endLine === undefined || input.startLine !== undefined, "endLine requires startLine."),
  v.check(input => input.startLine === undefined || input.endLine === undefined || input.endLine >= input.startLine && input.endLine - input.startLine < maxRangeLines, `A log range must contain 1 to ${maxRangeLines} lines.`),
)

export interface CheckLogExcerpt {
  text: string
  truncated: boolean
  totalLines: number
  includedLineRanges: number[][]
  /** The first line after a requested range, when the log continues. */
  nextLine?: number
}

export function parseCheckLogSelection(input: unknown): CheckLogSelection {
  const result = v.safeParse(selectionSchema, input)
  if (!result.success) throw presetsErrorDiagnostics.PRESETS_CHECK_LOG_SELECTION_INVALID({ reason: result.issues[0].message })
  return result.output
}

/** A failure-focused excerpt of a compacted log, or the complete lines the selection names. */
export function checkLogExcerpt(log: string, limit: number, selection: CheckLogSelection = {}): CheckLogExcerpt {
  if (selection.startLine === undefined && selection.tailLines === undefined) {
    const excerpt = diagnosticExcerpt(log, limit)
    return { text: excerpt.excerpt, truncated: !excerpt.complete, totalLines: excerpt.totalLines, includedLineRanges: excerpt.includedLineRanges }
  }
  const totalLines = countLines(log)
  const start = selection.tailLines === undefined ? selection.startLine! : Math.max(1, totalLines - selection.tailLines + 1)
  if (start > totalLines) throw presetsErrorDiagnostics.PRESETS_CHECK_LOG_START_PAST_END({ startLine: start, totalLines })
  const end = selection.tailLines === undefined ? Math.min(totalLines, selection.endLine ?? start + maxRangeLines - 1) : totalLines
  const truncated = start > 1 || end < totalLines
  let from = 0, to = log.length
  if (selection.tailLines !== undefined && truncated) {
    from = log.length
    for (let n = totalLines; n >= start; n--) from = log.lastIndexOf("\n", from - 1)
    from++
  } else {
    for (let n = 1; n < start; n++) from = log.indexOf("\n", from) + 1
    if (end < totalLines) {
      to = from - 1
      for (let n = start; n <= end; n++) to = log.indexOf("\n", to + 1)
    }
  }
  // Copy partial ranges so a short excerpt cannot keep the full log alive.
  return {
    text: truncated ? structuredClone(log.slice(from, to)) : log,
    truncated,
    totalLines,
    includedLineRanges: [[start, end]],
    ...end < totalLines ? { nextLine: end + 1 } : {},
  }
}
