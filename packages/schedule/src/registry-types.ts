import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { resolve } from "node:path"

import type { DiscoveredScheduleDefinition } from "./types.ts"

export const scheduleTypesFile = ".vitehub/schedule.d.ts"

function registryEntries(definitions: DiscoveredScheduleDefinition[]): string[] {
  return [...new Set(definitions.map(definition => definition.name))].sort().map(name => `    ${JSON.stringify(name)}: true`)
}

/** Types the names that `runSchedule()` (`ScheduleRegistry`) and `startSchedule()` (`StartableScheduleRegistry`) accept. */
export function createScheduleTypes(definitions: DiscoveredScheduleDefinition[], startableDefinitions: DiscoveredScheduleDefinition[], importBase = "@vite-hub/schedule"): string {
  return [
    `import ${JSON.stringify(importBase)}`,
    `declare module ${JSON.stringify(importBase)} {`,
    "  interface ScheduleRegistryState {",
    "    generated: true",
    "  }",
    "  interface ScheduleRegistry {",
    ...registryEntries(definitions),
    "  }",
    "  interface StartableScheduleRegistry {",
    ...registryEntries(startableDefinitions),
    "  }",
    "}",
    "",
  ].join("\n")
}

/** Writes `.vitehub/schedule.d.ts` when its contents change. */
export async function writeScheduleTypes(root: string, definitions: DiscoveredScheduleDefinition[], startableDefinitions: DiscoveredScheduleDefinition[], importBase = "@vite-hub/schedule"): Promise<void> {
  await writeFileIfChanged(resolve(root, scheduleTypesFile), createScheduleTypes(definitions, startableDefinitions, importBase))
}
