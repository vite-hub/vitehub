import { readFileSync } from "node:fs"

const heard = new WeakMap()
const allowed = JSON.parse(readFileSync(new URL("../allowed-differences.json", import.meta.url), "utf8")).filter(item => item.field === "logs")

function listen(page) {
  const logs = []
  heard.set(page, logs)
  page.on("console", message => ["warning", "error"].includes(message.type()) && logs.push(`${message.type()}: ${message.text()}`))
  page.on("pageerror", error => logs.push(`page error: ${error.message}`))
}

export const usedLogEntries = new Set()

function check(page) {
  const where = new URL(page.url()).searchParams
  const logs = heard.get(page).filter(log => {
    const entry = allowed.find(item => item.framework === where.get("framework") && [item.example ?? where.get("example")].flat().includes(where.get("example")) && log.includes(item.match))
    if (entry) usedLogEntries.add(JSON.stringify(entry))
    return !entry
  })
  if (logs.length) throw new Error(`the steps logged:\n  ${logs.join("\n  ")}`)
}

export function quiet(steps) {
  return [...steps, { name: "the steps logged no warning or error", run: check }].map(({ name, run }) => ({
    name,
    run: async (page) => {
      if (!heard.has(page)) listen(page)
      try {
        await run(page)
      } catch (error) {
        const where = new URL(page.url()).searchParams
        throw new Error(`${where.get("framework")} (${where.get("mode")}) failed at "${name}": ${error.message}\n  ${heard.get(page).join("\n  ")}`, { cause: error })
      }
    },
  }))
}
