import { deepStrictEqual } from "node:assert"
import { gzipSync } from "node:zlib"
import { parseCronExpression as baseline } from "cron-schedule"
import { build } from "esbuild"

import { parseCronExpression as candidate } from "../dist/index.js"

const cases = {
  wildcard: ["* * * * *"],
  daily: ["0 8 * * *", "30 2 * * *", "15 9 * * *"],
  intervals: ["*/5 * * * *", "*/15 * * * *", "*/10 * * * *"],
  weekdays: ["0 9 * * 1-5", "0 0 1,15 * 0", "0 8 29 2 *"],
  ranges: ["0,30 8-18/2 * JAN-Mar Mon-Fri", "1-59/3 1,9,23 1,15,31 */2 Sun-Sat/2"],
}

for (const name of ["cron-schedule", "../dist/index.js"]) {
  const { outputFiles } = await build({
    stdin: { contents: `export { parseCronExpression } from "${name}"`, resolveDir: import.meta.dirname },
    bundle: true, minify: true, format: "esm", platform: "browser", target: "es2023", write: false,
  })
  const bytes = outputFiles[0].contents
  console.log(`${name}: ${bytes.length} B minified, ${gzipSync(bytes).length} B gzip`)
}

let checksum = 0
function measure(parse, expressions, count) {
  const start = performance.now()
  for (let i = 0; i < count; i++) {
    const cron = parse(expressions[i % expressions.length])
    checksum += cron.minutes.length + cron.hours.length + cron.days.length + cron.months.length + cron.weekdays.length
  }
  return (performance.now() - start) * 1000 / count
}

const rows = []
for (const [name, expressions] of Object.entries(cases)) {
  for (const expression of expressions) {
    const { minutes, hours, days, months, weekdays } = baseline(expression)
    deepStrictEqual(candidate(expression), { minutes, hours, days, months, weekdays })
  }
  const results = [[], []]
  const parsers = [baseline, candidate]
  for (const parse of parsers) measure(parse, expressions, 3000)
  for (let round = 0; round < 31; round++) {
    for (const index of round % 2 ? [1, 0] : [0, 1]) {
      results[index].push(measure(parsers[index], expressions, 3000))
    }
  }
  const [before, after] = results.map(values => values.sort((a, b) => a - b))
  rows.push({
    name,
    "cron-schedule p50": before[15].toFixed(3),
    "@vite-hub/cron p50": after[15].toFixed(3),
    "cron-schedule p95": before[29].toFixed(3),
    "@vite-hub/cron p95": after[29].toFixed(3),
    "p50 speedup": (before[15] / after[15]).toFixed(2) + "x",
  })
}
console.log(`Node ${process.version}. Microseconds per parse, 31 batches of 3000. Checksum ${checksum}.`)
console.table(rows)
