import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { areaOf, baselineDir, catchBaselineDir } from "./comments.mjs"
import { lintSpans } from "./delete-comments.mjs"

function writeBaseline(dir, byFile, noun) {
  const areas = new Map()
  for (const [file, spans] of [...byFile].sort(([a], [b]) => a.localeCompare(b))) {
    const area = areas.get(areaOf(file)) ?? {}
    area[file] = spans.length
    areas.set(areaOf(file), area)
  }
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(dir)) {
    if (!areas.has(name.replace(/\.json$/, ""))) rmSync(join(dir, name))
  }
  let total = 0
  for (const [area, counts] of areas) {
    writeFileSync(join(dir, `${area}.json`), `${JSON.stringify(counts, null, 2)}\n`)
    total += Object.values(counts).reduce((sum, count) => sum + count, 0)
  }
  console.log(`The baseline allows ${total} ${noun} in ${areas.size} areas.`)
}

const byRule = lintSpans(["."])
writeBaseline(baselineDir, byRule.get("no-comments") ?? new Map(), "comments")
writeBaseline(catchBaselineDir, byRule.get("catch-reason") ?? new Map(), "empty catch blocks with no reason")
