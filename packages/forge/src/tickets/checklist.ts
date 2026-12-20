/*
 * The task list of a Markdown body, as a ticket checklist. GitHub and Linear share it.
 *
 * Items in a code fence or an HTML comment are not tasks, as on GitHub. `mapTasks()` is the one reader and writer of
 * the items, and it changes only the mark of an item, so the other bytes of the body stay.
 */
import type { TicketChecklistItem } from "./model.ts"

const fence = /^[ \t]*(`{3,}|~{3,})(.*)$/
const task = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]+)(.*)$/

export function readChecklist(body: string): TicketChecklistItem[] {
  const checklist: TicketChecklistItem[] = []
  mapTasks(body, (item) => {
    checklist.push(item)
    return item.done
  })
  return checklist
}

export function mapTasks(body: string, each: (task: TicketChecklistItem) => boolean): string {
  let fenced: string | undefined
  let comment = false
  let index = 0
  return body.replace(/^.*$/gm, (line) => {
    if (comment) {
      comment = !line.includes("-->")
      return line
    }
    const marker = fence.exec(line)
    if (fenced) {
      if (marker?.[1]![0] === fenced[0] && marker[1]!.length >= fenced.length && !marker[2]!.trim()) fenced = undefined
      return line
    }
    if (marker && (marker[1]![0] !== "`" || !marker[2]!.includes("`"))) {
      fenced = marker[1]
      return line
    }
    const start = /^[ \t]*<!--/.exec(line)
    if (start) {
      comment = !line.includes("-->", start[0].length)
      return line
    }
    const [, prefix, mark, suffix, text] = task.exec(line) ?? []
    if (prefix === undefined || text === undefined) return line
    const was = mark !== " "
    const done = each({ id: String(index++), text, done: was })
    return done === was ? line : `${prefix}${done ? "x" : " "}${suffix}${text}`
  })
}
