import { readFileSync } from "node:fs"
import { join } from "node:path"

import { normalizePath, readBaseline, repoRoot, writeBaseline } from "./comments.mjs"
import { lintDiagnostics } from "./delete-comments.mjs"
import { lineCeiling, lineCount, ratchetBaselineDir, ratchetRules } from "./ratchets.mjs"

const allowRaise = process.argv.includes("--allow-raise")

const counts = Object.fromEntries(ratchetRules.map(rule => [rule, {}]))
for (const diagnostic of lintDiagnostics(["packages"], { VITEHUB_RATCHET_BASELINE: "off" })) {
  const rule = /^vitehub-ratchet\((.+)\)$/.exec(diagnostic.code)?.[1]
  if (!rule) continue
  const file = normalizePath(diagnostic.filename)
  counts[rule][file] = rule === "max-file-lines"
    ? lineCeiling(lineCount(readFileSync(join(repoRoot, file), "utf8")))
    : (counts[rule][file] ?? 0) + 1
}

const raises = []
for (const rule of ratchetRules) {
  const previous = readBaseline(join(ratchetBaselineDir, rule))
  for (const [file, count] of Object.entries(counts[rule])) {
    if (count > (previous[file] ?? 0)) raises.push(`${rule}: ${file} ${previous[file] ?? 0} -> ${count}`)
  }
}
if (raises.length && !allowRaise) {
  console.error(`These counts would go up. Fix the code, or run again with --allow-raise if a reviewer agrees:\n${raises.join("\n")}`)
  process.exit(1)
}

for (const rule of ratchetRules) {
  const areas = writeBaseline(join(ratchetBaselineDir, rule), counts[rule])
  console.log(`${rule}: ${Object.keys(counts[rule]).length} files in ${areas} areas.`)
}
