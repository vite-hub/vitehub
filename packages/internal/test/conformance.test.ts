import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { defineDriverCapabilities, unsupportedOperation } from "../../runtime/src/capabilities.ts"
import { capabilityCases, defineCapabilityConformance, expectDocsMatrix, readDocsMatrix } from "../test-utils/conformance.ts"

import type { CapabilityCall, CapabilityConformance } from "../test-utils/conformance.ts"
import type { CapabilityFlags } from "../../runtime/src/capabilities.ts"

const fake = defineDriverCapabilities("fake", { delay: { max: "12h" }, durable: false, list: true, pause: false }, {
  durable: "The fake driver keeps runs in memory.",
  pause: "The fake driver has no pause.",
})

const other = defineDriverCapabilities("other", { delay: false, durable: true, list: true, pause: true }, {
  delay: "The other driver starts each run now.",
})

function handle<TFlags extends CapabilityFlags>(capabilities: TFlags) {
  const call = (operation: keyof TFlags & string): CapabilityCall => async () => capabilities[operation] === false
    ? [unsupportedOperation("FAKE", capabilities, operation), undefined]
    : [undefined, { operation }]
  return { capabilities, call }
}

function conformance<TFlags extends CapabilityFlags>(capabilities: TFlags, change: Partial<CapabilityConformance<TFlags>> = {}): CapabilityConformance<TFlags> {
  const { call } = handle(capabilities)
  const keys: Array<keyof TFlags & string> = ["delay", "list", "pause"]
  return {
    capabilities,
    facts: ["durable"],
    operations: Object.fromEntries(keys.map(key => [key, call(key)])) as CapabilityConformance<TFlags>["operations"],
    primitive: "FAKE",
    ...change,
  }
}

async function failures(options: CapabilityConformance<CapabilityFlags>): Promise<string[]> {
  const failed: string[] = []
  for (const { name, run } of capabilityCases(options)) await run().catch(() => failed.push(name))
  return failed
}

defineCapabilityConformance(conformance(fake))
defineCapabilityConformance(conformance(other))

describe("capabilityCases()", () => {
  it("fails a false flag without a reason", async () => {
    const unexplained = defineDriverCapabilities("fake", { list: false } as { list: boolean }, {} as { list: string })
    expect(await failures(conformance(unexplained, { facts: ["list"], operations: {} }))).toEqual(["gives a reason for the false flag list"])
  })

  it("fails a false flag that returns another code, and a true flag that returns the unsupported code", async () => {
    const wrong: CapabilityCall = async () => [{ code: "FAKE_RUN_FAILED" }, undefined]
    const unsupported: CapabilityCall = async () => [unsupportedOperation("FAKE", fake, "list"), undefined]
    expect(await failures(conformance(fake, { operations: { ...conformance(fake).operations, list: unsupported, pause: wrong } }))).toEqual([
      "does not return FAKE_OPERATION_UNSUPPORTED for list",
      "returns FAKE_OPERATION_UNSUPPORTED for pause",
    ])
  })

  it("fails a boolean flag with no operation and no fact, and capabilities from a plain object", async () => {
    expect(await failures(conformance(fake, { facts: [] }))).toEqual(["has an operation or a fact for each boolean flag"])
    expect(await failures(conformance({ list: true }, { operations: { list: async () => [undefined, []] } }))).toEqual(["declares the capabilities with defineDriverCapabilities()"])
  })
})

describe("expectDocsMatrix()", () => {
  const table = (pause: string) => [
    "# Hosts",
    "",
    "| Capability | Fake (`vite dev`) | Other |",
    "| --- | --- | --- |",
    "| `durable` | No | Yes |",
    "| `list` | Yes | Yes |",
    `| \`pause\` | ${pause} | Yes |`,
    "| `delay` | Up to 12h | No. Each run starts now. |",
    "",
    "| Behavior | Fake | Other |",
    "| --- | --- | --- |",
    "| `queued` | Yes | No |",
  ].join("\n")
  let folder: string

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vitehub-conformance-"))
  })
  afterAll(async () => {
    await rm(folder, { force: true, recursive: true })
  })

  async function write(markdown: string): Promise<string> {
    const file = join(folder, `${Math.random().toString(36).slice(2)}.md`)
    await writeFile(file, markdown)
    return file
  }

  it("reads the rows of the capability table and stops at its end", () => {
    expect(readDocsMatrix("| Capability | A | B |\n| --- | --- | --- |\n| `x`, `y` | Yes | No |\n\n| Capability | C |\n| --- | --- |\n| `z` | Yes |")).toEqual({
      hosts: ["A", "B"],
      rows: { x: ["Yes", "No"], y: ["Yes", "No"] },
    })
  })

  it("passes when the table says what the drivers declare", async () => {
    await expectDocsMatrix(await write(table("No, the driver has no pause.")), { Fake: fake, Other: other })
  })

  it("fails when a cell drifts from the driver", async () => {
    await expect(expectDocsMatrix(await write(table("Yes")), { Fake: fake, Other: other })).rejects.toThrow()
  })

  it("fails when a limit cell does not name the limit", async () => {
    const markdown = table("No").replace("Up to 12h", "Up to 1 day")
    await expect(expectDocsMatrix(await write(markdown), { Fake: fake, Other: other })).rejects.toThrow()
  })

  it("fails when a flag has no row, or a host has no column", async () => {
    await expect(expectDocsMatrix(await write(table("No").replace("| `durable` | No | Yes |\n", "")), { Fake: fake, Other: other })).rejects.toThrow("exactly the flags")
    await expect(expectDocsMatrix(await write(table("No")), { Fake: fake, Missing: other })).rejects.toThrow("no column for Missing")
  })
})
