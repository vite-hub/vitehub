/**
 * Finds the event listeners of an app: each file in `<server dir>/events/` is one listener, named by its file name
 * without the extension. The name is the identity of the listener's deliveries, so it must stay stable and unique
 * across server directories. Renders the Nitro plugin that installs the listeners.
 */
import { existsSync, readdirSync } from "node:fs"
import { join } from "pathe"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

export const eventsPluginFile = ".vitehub/nitro/database/events.mjs"
export const eventsSweepScheduleFile = ".vitehub/database/events-sweep.mjs"

const listenerFile = /^(.+)\.(?:[cm]?[jt]s)$/
const listenerName = /^[a-z0-9][a-z0-9-]*$/

export interface EventListenerFile {
  name: string
  file: string
}

export function findEventListeners(serverDirs: readonly string[]): EventListenerFile[] {
  const found = new Map<string, string>()
  for (const directory of serverDirs) {
    const folder = join(directory, "events")
    if (!existsSync(folder)) continue
    for (const entry of readdirSync(folder).sort()) {
      const name = listenerFile.exec(entry)?.[1]
      if (!name || entry.endsWith(".d.ts") || name.startsWith("_") || name.startsWith(".")) continue
      const file = join(directory, "events", entry)
      if (!listenerName.test(name)) throw databaseErrorDiagnostics.DATABASE_EVENT_LISTENER_NAME_INVALID({ file })
      const other = found.get(name)
      if (other) throw databaseErrorDiagnostics.DATABASE_EVENT_LISTENER_DUPLICATE({ files: [other, file], name })
      found.set(name, file)
    }
  }
  return [...found].map(([name, file]) => ({ file, name }))
}

export function renderEventsPlugin(listeners: readonly EventListenerFile[], eventsImport: string): string {
  return [
    `import { installEvents } from ${JSON.stringify(eventsImport)}`,
    ...listeners.map((listener, index) => `import listener${index} from ${JSON.stringify(listener.file)}`),
    "",
    "export default function viteHubEvents() {",
    `  installEvents({ ${listeners.map((listener, index) => `${JSON.stringify(listener.name)}: listener${index}`).join(", ")} })`,
    "}",
    "",
  ].join("\n")
}

/** The Schedule that runs due deliveries again. The Schedule build reads its cron from this literal source. */
export function renderEventsSweepSchedule(): string {
  return [
    "import { defineSchedule } from \"vite-hub/schedule\"",
    "import { useEvents } from \"vite-hub/events\"",
    "",
    "export default defineSchedule({",
    "  cron: \"*/5 * * * *\",",
    "  manual: true,",
    "  run: async () => await useEvents().sweep(),",
    "})",
    "",
  ].join("\n")
}
