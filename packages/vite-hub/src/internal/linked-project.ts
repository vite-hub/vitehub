import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { isRecord } from "@vite-hub/internal/object"

const linkFile = ".vitehub/link.json"

function targetOf(link: Record<string, unknown>, host: string): unknown {
  if (link.schemaVersion === 1) return link.host === host ? link : undefined
  if (link.schemaVersion === 2 && isRecord(link.targets)) return link.targets[host]
}

/** The project name of the `host` target in `.vitehub/link.json`, which `vitehub deploy` deploys to. */
export function readLinkedProjectName(projectRoot: string, host: string): string | undefined {
  const file = join(projectRoot, linkFile)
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
  const project = isRecord(target) ? target.project : undefined
  const name = isRecord(project) ? project.name : undefined
  return typeof name === "string" && name.trim() ? name : undefined
}
