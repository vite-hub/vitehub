import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { hubAuth } from "@vite-hub/auth/vite"
import { collectDatabaseContributions } from "@vite-hub/database/vite"
import { resolveConfig } from "vite"
import { expect, it, onTestFinished } from "vitest"

import { hubCms } from "../../cms/src/vite.ts"
import { hubForms } from "../../forms/src/vite.ts"

it("collects Forms and Auth tables once with the built-in CMS plugin present", async () => {
  const projects = join(import.meta.dirname, "..", ".vitest-tmp")
  await mkdir(projects, { recursive: true })
  const root = await mkdtemp(join(projects, "forms-database-"))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  const definition = join(root, "postgres.ts")
  await mkdir(join(root, "server", "forms"), { recursive: true })
  await writeFile(join(root, "package.json"), '{"name":"forms-database-test","type":"module"}\n')
  await writeFile(join(root, "server", "forms", "contact.ts"), "export default defineForm({ schema })\n")
  await writeFile(join(root, "server", "auth.ts"), "import { defineAuth } from 'vite-hub/auth'\nimport { authDatabase } from 'vite-hub/auth/database'\nexport default defineAuth({ database: authDatabase() })\n")
  await writeFile(definition, "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ dialect: 'postgresql', schema: {} })\n")

  const forms = hubForms({ database: true })
  const auth = hubAuth(undefined, { importBase: "vite-hub/auth" })
  const cms = hubCms()
  const collectForms = forms.vitehub.databases
  let calls = 0
  forms.vitehub.databases = (context) => {
    expect(++calls, "Forms must not re-enter Database discovery").toBe(1)
    return collectForms(context)
  }
  const contributed = { name: "app/database", vitehub: { databases: () => [{ name: "default", definition }] } }
  const config = await resolveConfig({ configFile: false, root, plugins: [forms, auth, cms, contributed] }, "serve")
  const { tables } = await collectDatabaseContributions(config.plugins, { projectRoot: root, root, rootDir: root })

  expect(tables).toMatchObject([
    { name: "auth", dialect: "postgresql", definition: { export: "authPostgresSchema" } },
    { name: "forms", dialect: "postgresql", definition: { export: "formsPostgresSchema" } },
  ])
})

it("gives Forms tables the dialect of an inline database option", async () => {
  const projects = join(import.meta.dirname, "..", ".vitest-tmp")
  await mkdir(projects, { recursive: true })
  const root = await mkdtemp(join(projects, "forms-inline-dialect-"))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  await mkdir(join(root, "server", "forms"), { recursive: true })
  await writeFile(join(root, "package.json"), '{"name":"forms-inline-dialect-test","type":"module"}\n')
  await writeFile(join(root, "server", "forms", "contact.ts"), "export default defineForm({ schema })\n")

  const config = await resolveConfig({ configFile: false, root, plugins: [hubForms({ database: true })] }, "serve")
  const context = { projectRoot: root, root, rootDir: root }

  expect((await collectDatabaseContributions(config.plugins, context)).tables).toMatchObject([{ name: "forms", dialect: "sqlite" }])
  expect((await collectDatabaseContributions(config.plugins, { ...context, database: { dialect: "postgresql" } })).tables)
    .toMatchObject([{ name: "forms", dialect: "postgresql", definition: { export: "formsPostgresSchema" } }])
})
