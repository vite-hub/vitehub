import { readdir, readFile, stat } from "node:fs/promises"

import { expect, it } from "vitest"

import { capabilityReaders } from "../src/capabilities.ts"

const packagesDir = new URL("../../", import.meta.url)
const notDriverCapabilities = new Set(["agent", "cli", "runtime"])

async function exists(url: URL): Promise<boolean> {
  return await stat(url).then(() => true, () => false)
}

it("has a capability reader and a capabilities export for each package with src/capabilities.ts", async () => {
  const names = (await readdir(packagesDir, { withFileTypes: true })).filter(entry => entry.isDirectory() && !notDriverCapabilities.has(entry.name)).map(entry => entry.name)
  const owners: { primitive: string, packageName: string, subpath: string }[] = []
  for (const name of names) {
    if (await exists(new URL(`${name}/src/capabilities.ts`, packagesDir))) owners.push({ primitive: name, packageName: name, subpath: "./capabilities" })
    if (await exists(new URL(`${name}/src/task/capabilities.ts`, packagesDir))) owners.push({ primitive: `${name}-task`, packageName: name, subpath: "./task/capabilities" })
  }
  const readers = capabilityReaders.map(reader => reader.primitive)
  expect(owners.map(owner => owner.primitive).filter(primitive => !readers.includes(primitive))).toEqual([])
  for (const owner of owners) {
    const manifest: { exports: Record<string, unknown> } = JSON.parse(await readFile(new URL(`${owner.packageName}/package.json`, packagesDir), "utf8"))
    expect(Object.hasOwn(manifest.exports, owner.subpath), `${owner.packageName} exports ${owner.subpath}`).toBe(true)
  }
  expect(readers).toEqual([...readers].sort())
})
