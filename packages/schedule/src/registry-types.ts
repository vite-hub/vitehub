import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { dirname, isAbsolute, relative, resolve } from "node:path"

import { startedSchedulesTickName } from "./runtime/started-name.ts"

import type { DiscoveredScheduleDefinition } from "./types.ts"

export const scheduleTypesFile = ".vitehub/schedule.d.ts"

function registryEntries(file: string, definitions: DiscoveredScheduleDefinition[]): string[] {
  const byName = new Map(definitions.map(definition => [definition.name, definition.handler]))
  return [...byName.keys()].sort().map((name) => {
    const handler = byName.get(name)!
    if (!isAbsolute(handler) || name === startedSchedulesTickName) return `    ${JSON.stringify(name)}: true`
    const path = relative(dirname(file), handler).replaceAll("\\", "/")
    return `    ${JSON.stringify(name)}: typeof import(${JSON.stringify(path.startsWith(".") ? path : `./${path}`)}).default`
  })
}

/** Types the names that `useSchedule()` accepts: the Definitions with `cron` and the ones without it. */
export function createScheduleTypes(file: string, definitions: DiscoveredScheduleDefinition[], startableDefinitions: DiscoveredScheduleDefinition[], importBase = "@vite-hub/schedule"): string {
  return [
    `import ${JSON.stringify(importBase)}`,
    `declare module ${JSON.stringify(importBase)} {`,
    "  interface ScheduleRegistryState {",
    "    generated: true",
    "  }",
    "  interface ScheduleRegistry {",
    ...registryEntries(file, [...definitions, ...startableDefinitions]),
    "  }",
    "}",
    "",
  ].join("\n")
}

/** Writes `.vitehub/schedule.d.ts` when its contents change. */
export async function writeScheduleTypes(root: string, definitions: DiscoveredScheduleDefinition[], startableDefinitions: DiscoveredScheduleDefinition[], importBase = "@vite-hub/schedule"): Promise<void> {
  const file = resolve(root, scheduleTypesFile)
  await writeFileIfChanged(file, createScheduleTypes(file, definitions, startableDefinitions, importBase))
}
