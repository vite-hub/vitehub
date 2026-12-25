import { readdir, readFile } from "node:fs/promises"
import { createRequire } from "node:module"

import { expect, it } from "vitest"

import { connections } from "../dist/agent.js"

it("publishes the Agent primitive entry used by generated routes", async () => {
  const require = createRequire(import.meta.url)
  expect(require.resolve("@vite-hub/connections/agent")).toContain("/dist/agent.js")
  expect(typeof connections.runtime).toBe("function")
})

it("names no import from the optional drizzle-orm peer in the built files, so an app without it can bundle them", async () => {
  const dist = new URL("../dist/", import.meta.url)
  const files = (await readdir(dist, { recursive: true })).filter(file => file.endsWith(".js"))
  const sources = await Promise.all(files.map(async file => ({ file, source: await readFile(new URL(file, dist), "utf8") })))
  const stores = sources.filter(({ source }) => /^import \* as \w+ from "drizzle-orm"/m.test(source)).map(({ file }) => file.replace(/-[\w-]{8}\.js$/, ".js"))

  expect(sources.filter(({ source }) => /^import (?:\w+, )?\{[^}]*\} from "drizzle-orm"/m.test(source)).map(({ file }) => file)).toEqual([])
  expect(stores).toEqual(["store.js"])
})
