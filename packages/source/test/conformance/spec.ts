import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"

import type { SourceCapabilities } from "../../src/capabilities.ts"

export type SourceOutcome = Promise<readonly [error: unknown, data: unknown]>

export interface ConformanceReader {
  readonly capabilities: SourceCapabilities
  loadCapabilities(): SourceOutcome
  keys(): SourceOutcome
  read(key: string): SourceOutcome
  list(): SourceOutcome
  meta(key: string): SourceOutcome
  revision(): SourceOutcome
}

export interface SourceConformanceHost {
  name: string
  capabilities: SourceCapabilities
  key: string
  content: string
  open: (rootDir: string) => ConformanceReader
  before?: () => void
  after?: () => void
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

export function defineSourceConformanceSuite(host: SourceConformanceHost): void {
  const { capabilities, key } = host
  let rootDir = ""
  let reader: ConformanceReader | undefined
  const open = () => reader ??= host.open(rootDir)

  beforeAll(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "vitehub-source-conformance-"))
    await mkdir(join(rootDir, "docs"))
    await writeFile(join(rootDir, "docs", "start.md"), host.content)
    host.before?.()
  })

  afterAll(async () => {
    host.after?.()
    await rm(rootDir, { force: true, recursive: true })
  })

  defineCapabilityConformance({
    capabilities,
    operations: {
      files: () => open().read(key),
      meta: () => open().meta(key),
      revision: () => open().revision(),
    },
    primitive: "SOURCE",
  })

  describe(`source conformance: ${host.name}`, () => {
    it("reports the capabilities of the loader on the first read", () => {
      expect(open().capabilities).toBe(capabilities)
    })

    it("loads the same capabilities with loadCapabilities()", async () => {
      expect(await open().loadCapabilities()).toEqual([undefined, capabilities])
    })

    it("lists the keys of the loader", async () => {
      expect(await open().keys()).toEqual([undefined, [key]])
    })

    it("reads the content of an item", async () => {
      expect(await open().read(key)).toEqual([undefined, host.content])
    })

    it("lists one page of entries", async () => {
      const [error, page] = await open().list()
      expect(error).toBeUndefined()
      expect(field(page, "cursor")).toBeNull()
      expect(field(page, "items")).toHaveLength(1)
    })

    it.skipIf(!capabilities.revision)("resolves the revision", async () => {
      const [error, revision] = await open().revision()
      expect(error).toBeUndefined()
      expect(String(field(revision, "id")).trim()).not.toBe("")
    })

    it.skipIf(capabilities.revision)("returns SOURCE_OPERATION_UNSUPPORTED for the revision", async () => {
      const [error] = await open().revision()
      expect(field(error, "code")).toBe("SOURCE_OPERATION_UNSUPPORTED")
    })
  })
}
