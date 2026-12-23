import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { VITEHUB_PROJECT_ROOT } from "@vite-hub/internal/build/vite"
import { afterEach, expect, it } from "vitest"

import { hubPayments } from "../src/vite.ts"

import type { ConfigEnv, Plugin, UserConfig } from "vite"

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function project(entry: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-payments-"))
  roots.push(root)
  await mkdir(join(root, entry, ".."), { recursive: true })
  await writeFile(join(root, entry), "export default {}\n")
  return root
}

async function configure(plugin: Plugin, root: string) {
  const config: UserConfig & Record<PropertyKey, unknown> = { root, [VITEHUB_PROJECT_ROOT]: root }
  const hook = plugin.config as { handler: (config: UserConfig, env: ConfigEnv) => Promise<void> }
  await hook.handler(config, { command: "build", mode: "production" })
}

it("stops the build when the app has payments and no Database", async () => {
  const root = await project("server/payments.ts")
  await expect(configure(hubPayments({ database: false }), root)).rejects.toMatchObject({ code: "PAYMENTS_DATABASE_OFF" })
  expect(await hubPayments({ database: false }).vitehub.databases({ projectRoot: root })).toEqual([])
})

it("finds the payments of a server directory that only the Database context names", async () => {
  const root = await project("app/server/payments.ts")
  const tables = await hubPayments({ database: true }).vitehub.databases({ projectRoot: root, serverDirs: ["app/server"] })
  expect(tables).toMatchObject([{ name: "payments", dialect: "sqlite" }])
})
