const heard = new WeakMap()

function listen(page) {
  const logs = []
  heard.set(page, logs)
  page.on("console", message => ["warning", "error"].includes(message.type()) && logs.push(`${message.type()}: ${message.text()}`))
  page.on("pageerror", error => logs.push(`page error: ${error.message}`))
}

function check(page) {
  const logs = heard.get(page)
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
