import { readFileSync } from "node:fs"
import { join } from "node:path"

import { isRecord } from "@vite-hub/internal/object"

export function readLinkedProjectName(projectRoot: string, host: string): string | undefined {
  let link: unknown
  try {
    link = JSON.parse(readFileSync(join(projectRoot, ".vitehub/link.json"), "utf8"))
  }
  catch {
    return
  }
  if (!isRecord(link)) return
  const target = link.schemaVersion === 1 && link.host === host ? link
    : link.schemaVersion === 2 && isRecord(link.targets) ? link.targets[host] : undefined
  const project = isRecord(target) ? target.project : undefined
  const name = isRecord(project) ? project.name : undefined
  return typeof name === "string" && name.trim() ? name : undefined
}
