/** Output of `vitehub content trash` and `vitehub content purge`. */
import type { ContentCliContext } from "./cli.ts"
import type { ContentDevPurgeResult, ContentDevTrashResult } from "./results.ts"

export function writeTrash(result: ContentDevTrashResult, context: ContentCliContext): void {
  if (!result.entries.length) {
    context.stderr.write("The trash is empty.\n")
    return
  }
  const lines = result.entries.map(entry => `${entry.collection}/${entry.id}${entry.locale ? ` (${entry.locale})` : ""}  ${entry.removedAt}  ${entry.published ? "published" : "draft only"}`)
  context.stdout.write(`${lines.join("\n")}\nRestore one with \`vitehub content restore <collection> <id>\`.\n`)
}

export function writePurged(result: ContentDevPurgeResult, context: ContentCliContext): void {
  const count = result.purged.length
  context.stdout.write(`Dropped ${count} trash record${count === 1 ? "" : "s"}. The revisions keep the text.\n`)
}
