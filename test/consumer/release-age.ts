import { readFileSync } from "node:fs"
import { join } from "node:path"

import { array, object, parse, string } from "valibot"
import { parse as parseYaml } from "yaml"

const workspaceSchema = object({ minimumReleaseAgeExclude: array(string()) })

export function skipVersionsYoungerThanADay(repoRoot: string) {
  const { minimumReleaseAgeExclude } = parse(workspaceSchema, parseYaml(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8")))
  return [
    "minimumReleaseAge: 1440",
    "minimumReleaseAgeExclude:",
    ...minimumReleaseAgeExclude.map(spec => `  - ${JSON.stringify(spec)}`),
  ]
}
