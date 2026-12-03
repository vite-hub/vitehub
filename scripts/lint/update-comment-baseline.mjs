import { baselineDir, writeBaseline } from "./comments.mjs"
import { bannedComments } from "./delete-comments.mjs"

const counts = Object.fromEntries([...bannedComments(["."])].map(([file, spans]) => [file, spans.length]))
const areas = writeBaseline(baselineDir, counts)
const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
console.log(`The baseline allows ${total} comments in ${areas} areas.`)
