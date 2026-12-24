import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

describe("published Forge package", () => {
  it.each(["immediate", "delayed"])("observes %s promise rejections with an already-aborted signal", (timing) => {
    const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url))
    const output = execFileSync(process.execPath, ["--unhandled-rejections=strict", "--input-type=module", "-e", `
      import assert from "node:assert/strict"
      import { pathToFileURL } from "node:url"
      const { withSignal } = await import(pathToFileURL(process.argv[1]).href)
      const reason = new Error("cancelled")
      const failure = new Error("operation failed")
      const operation = process.argv[2] === "immediate"
        ? Promise.reject(failure)
        : new Promise((_, reject) => setImmediate(() => reject(failure)))
      await assert.rejects(withSignal(operation, AbortSignal.abort(reason)), error => error === reason)
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      console.log("ok")
    `, entry, timing], { encoding: "utf8", timeout: 15_000 })
    expect(output.trim()).toBe("ok")
  })

  it("loads its entries and every provider without consumer-installed forges", () => {
    const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url))
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict"
      import { registerHooks } from "node:module"
      import { pathToFileURL } from "node:url"

      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "forges" || specifier.startsWith("forges/")) {
            throw new Error("Consumer must not need to install " + specifier)
          }
          return nextResolve(specifier, context)
        },
      })
      const { forgeProvider, NotFoundError } = await import(pathToFileURL(process.argv[1]).href)
      for (const forge of ["github", "gitlab", "forgejo", "gitea"]) {
        const provider = await forgeProvider({
          forge,
          baseUrl: "https://forge.example.test",
          fetch: async () => new Response("Not Found", { status: 404 }),
        })
        await assert.rejects(provider.repos.get({ owner: "owner", name: "repo" }), NotFoundError)
      }
      const { airtableTickets, githubTickets } = await import(new URL("./tickets.js", pathToFileURL(process.argv[1])).href)
      const github = await forgeProvider({ forge: "github", fetch: async () => new Response("Not Found", { status: 404 }) })
      assert.equal(await githubTickets(github).get({ source: "github", key: "owner/repo#1" }), undefined)
      const airtable = airtableTickets({ token: "pat", baseId: "app", table: "tbl", fields: { key: "Key", title: "Title" }, fetch: async () => Response.json({ records: [] }) })
      assert.equal(await airtable.get({ source: "airtable", key: "NOR-1" }), undefined)
      console.log("ok")
    `, entry], { encoding: "utf8", timeout: 15_000 })
    expect(output.trim()).toBe("ok")
  })
})
