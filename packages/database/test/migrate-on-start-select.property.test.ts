import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { selectLocalStartDatabases, selectMigrateOnStartDatabases } from "../src/internal/migrate-on-start.ts"

import type { ResolvedDBViteConfig } from "../src/types.ts"

type Url = "file" | "libsql" | "env" | "none"

interface Spec {
  dialect: "postgresql" | "sqlite"
  http: boolean
  url: Url
}

const spec: fc.Arbitrary<Spec> = fc.record({
  dialect: fc.constantFrom("postgresql", "sqlite"),
  http: fc.boolean(),
  url: fc.constantFrom("file", "libsql", "env", "none"),
})

const specs = fc.array(spec, { maxLength: 5 })
const host = fc.constantFrom("node", "cloudflare", "vercel", undefined)

function urlOf(url: Url) {
  if (url === "file") return { url: "file:app.sqlite" }
  if (url === "libsql") return { url: "libsql://app.turso.io" }
  if (url === "env") return { url: { env: "DATABASE_URL" } }
  return undefined
}

function configOf(list: Spec[]) {
  const names = list.map((_, index) => `db${index}`)
  const databases = Object.fromEntries(list.map((item, index) => [names[index]!, {
    dialect: item.dialect,
    ...item.http ? { cloudflare: { http: {} } } : {},
    ...urlOf(item.url) ? { connection: urlOf(item.url) } : {},
  }]))
  return { names, config: { databaseNames: names, databases, definitions: [] } as unknown as ResolvedDBViteConfig }
}

describe("migrate on start defaults (#5819)", () => {
  it("on Node, sends each Database to one of three places: migrate now, migrate if local, or never", () => {
    fc.assert(fc.property(specs, (list) => {
      const { config, names } = configOf(list)
      const settings = { allowDataLoss: false, explicit: false }
      const now = selectMigrateOnStartDatabases(config, settings, "node")
      const ifLocal = selectLocalStartDatabases(config, settings, "node")
      const expectedNow = names.filter((_, index) => list[index]!.dialect === "postgresql" || (!list[index]!.http && list[index]!.url === "file"))
      const expectedIfLocal = names.filter((_, index) => list[index]!.dialect === "sqlite" && !list[index]!.http && (list[index]!.url === "env" || list[index]!.url === "none"))
      expect(now).toEqual(expectedNow)
      expect(ifLocal).toEqual(expectedIfLocal)
    }), propertyRuns())
  })

  it("selects nothing by default when the host is not Node", () => {
    fc.assert(fc.property(specs, host.filter(item => item !== "node"), (list, hostName) => {
      const { config } = configOf(list)
      const settings = { allowDataLoss: false, explicit: false }
      expect(selectMigrateOnStartDatabases(config, settings, hostName)).toEqual([])
      expect(selectLocalStartDatabases(config, settings, hostName)).toEqual([])
    }), propertyRuns())
  })
})
