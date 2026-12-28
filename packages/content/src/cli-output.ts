/** Output of the list commands `revisions`, `scheduled` and `sitemap`. */
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import { renderContentSitemap } from "./sitemap.ts"

import type { ContentCliContext } from "./cli.ts"
import type { ContentDevRevisionsResult, ContentDevSchedulesResult, ContentDevSitemapResult } from "./results.ts"

export function writeRevisions(result: ContentDevRevisionsResult, context: ContentCliContext): void {
  if (!result.revisions.length) context.stderr.write(`No ${result.ref} revisions of ${result.collection}/${result.id}.\n`)
  for (const revision of result.revisions) {
    const content: unknown = revision.metadata?.content
    const action: unknown = isRecord(content) ? content.action : undefined
    context.stdout.write(`${[revision.id, new Date(revision.createdAt).toISOString(), String(action) === action ? action : "", revision.message ?? ""].filter(Boolean).join("  ")}\n`)
  }
  if (result.cursor) context.stderr.write(`More revisions may exist. Next page: --cursor ${result.cursor}\n`)
}

export function writeSchedules(result: ContentDevSchedulesResult, context: ContentCliContext): void {
  if (!result.schedules.length) {
    context.stderr.write("No schedules.\n")
    return
  }
  const width = Math.max(...result.schedules.map(schedule => schedule.status.length))
  const lines = result.schedules.flatMap((schedule) => {
    const documents = schedule.expect.map(document => `${document.collection}/${document.id}`).join(", ")
    const line = `${schedule.status.padEnd(width)}  ${schedule.at}  ${schedule.id}  ${documents}`
    return schedule.failure ? [line, `  ${schedule.failure.code}: ${schedule.failure.message.replace(/^\[vitehub\]\s*/, "").split("\n")[0]}`] : [line]
  })
  context.stdout.write(`${lines.join("\n")}\n`)
}

export function writeSitemap(result: ContentDevSitemapResult, parsed: { xml: boolean }, context: ContentCliContext): void {
  if (parsed.xml) {
    context.stdout.write(renderContentSitemap(result.entries))
    return
  }
  if (!result.entries.length) {
    context.stderr.write("No sitemap URLs. Add `url` to documents() and publish documents that are not noindex.\n")
    return
  }
  context.stdout.write(`${result.entries.map(entry => entry.lastmod ? `${entry.loc}  ${entry.lastmod}` : entry.loc).join("\n")}\n`)
}
