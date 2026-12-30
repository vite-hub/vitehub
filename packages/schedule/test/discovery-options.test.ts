import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { tempRoot } from "./support/temp-root.ts"
import { discoverScheduleDefinitions } from "../src/discovery.ts"

async function fixture(source: string, server: boolean, extension = ".ts") {
  const rootDir = await tempRoot("vitehub-schedule-options-", tmpdir())
  const directory = server ? join(rootDir, "server", "schedules") : rootDir
  await mkdir(directory, { recursive: true })
  const file = join(directory, `${server ? "daily" : "daily.schedule"}${extension}`)
  await writeFile(file, source)
  return { file, discover: () => discoverScheduleDefinitions(server
    ? { mode: "server-schedules", scanDirs: [join(rootDir, "server")] }
    : { rootDir }) }
}

describe("Schedule JSX discovery", () => {
  it("reads literal metadata from a server .tsx definition", async () => {
    const { discover } = await fixture("export default defineSchedule({ cron: '0 9 * * *', run: () => <Email></Email>, manual: true })", true, ".tsx")
    expect(discover()).toMatchObject([{ name: "daily", manual: true }])
  })
})

describe("Schedule option discovery", () => {
  it.each([
    "const allowed = true;\nexport default defineSchedule({ cron: '0 9 * * *', run() {}, manual: allowed })",
    "const options = { manual: true };\nexport default defineSchedule({ ...options, cron: '0 9 * * *', run() {} })",
    "const key = 'manual';\nexport default defineSchedule({ [key]: true, cron: '0 9 * * *', run() {} })",
    "export default defineSchedule({ get manual() { return true }, cron: '0 9 * * *', run() {} })",
  ])("rejects unsupported options instead of silently omitting manual runs", async (source) => {
    const { file, discover } = await fixture(source, false)
    expect(discover).toThrow(file)
    expect(discover).toThrow(/manual.*literal|literal.*manual/)
  })

  it("rejects quoted metadata methods", async () => {
    const { file, discover } = await fixture(`export default defineSchedule({ cron: '0 9 * * *', run() {}, "manual"() { return true } })`, false)
    expect(discover).toThrow(file)
    expect(discover).toThrow(/literal true or false/)
  })

  it("identifies an indirect default export at the definition call", async () => {
    const { file, discover } = await fixture("\nconst daily = defineSchedule({ cron: '0 9 * * *', run() {} }); export default daily", false)
    expect(discover).toThrow(`${file}:2:`)
    expect(discover).toThrow(/direct default export/)
  })

  it.each([true, false])("preserves literal manual %s with a nested spread in the handler", async (manual) => {
    const { discover } = await fixture(`export default defineSchedule({
      cron: '0 9 * * *',
      run() { const nested = { ...{ manual: !${manual} } }; return nested },
      'manual': ${manual} /* explicit build option */,
    })`, false)
    expect(discover()).toMatchObject([{ name: "daily", manual }])
  })
})
