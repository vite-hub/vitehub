import { baselineDir, catchBaselineDir, writeBaseline } from "./comments.mjs"
import { lintSpans } from "./delete-comments.mjs"

function update(dir, byFile, noun) {
  const counts = Object.fromEntries([...byFile].map(([file, spans]) => [file, spans.length]))
  const areas = writeBaseline(dir, counts)
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
  console.log(`The baseline allows ${total} ${noun} in ${areas} areas.`)
}

const byRule = lintSpans(["."])
update(baselineDir, byRule.get("no-comments") ?? new Map(), "comments")
update(catchBaselineDir, byRule.get("catch-reason") ?? new Map(), "empty catch blocks with no reason")
