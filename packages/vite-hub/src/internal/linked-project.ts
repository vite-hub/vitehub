import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { isRecord } from "@vite-hub/internal/object"

const linkFile = ".vitehub/link.json"

function targetOf(link: Record<string, unknown>, host: string): unknown {
  if (link.schemaVersion === 1) return link.host === host ? link : undefined
  if (link.schemaVersion === 2 && isRecord(link.targets)) return link.targets[host]
}

export function readLinkedProject(projectRoot: string, host: string): { name: string, resourceScope?: string } | undefined {
  const file = join(process.env.VITEHUB_LINK_ROOT ?? projectRoot, linkFile)
  if (!existsSync(file)) return
  let link: unknown
  try {
    link = JSON.parse(readFileSync(file, "utf8"))
  }
  catch {
    return
  }
  if (!isRecord(link)) return
  const target = targetOf(link, host)
  if (!isRecord(target)) return
  const project = target.project
  const name = isRecord(project) ? project.name : undefined
  if (typeof name !== "string" || !name.trim()) return
  return { name, resourceScope: typeof target.resourceScope === "string" ? target.resourceScope : undefined }
}
