import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"

import { afterAll, describe, expect, it } from "vitest"

import { detectCodemods, formatMigrationReport, formatReport, runCodemod, runMigration } from "../src/index.ts"
import { pageRoute, pathMatches } from "../src/nuxt-better-auth/pages.ts"
import { withVersionPlaceholder } from "./fixture-version.ts"

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url))
const scratch = fileURLToPath(new URL("../.tmp/nuxt-better-auth-test/", import.meta.url))

afterAll(() => rm(scratch, { recursive: true, force: true }))

async function createApp(files: Record<string, string>) {
  await mkdir(scratch, { recursive: true })
  const cwd = await mkdtemp(join(scratch, "app-"))
  for (const [file, code] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, file)), { recursive: true })
    await writeFile(join(cwd, file), code)
  }
  return cwd
}

const serverConfig = "import { defineServerAuth } from '@nuxtjs/better-auth/config'\n\nexport default defineServerAuth({ emailAndPassword: { enabled: true } })\n"

describe("nuxt-better-auth", () => {
  it.each([
    ["nuxt.config.ts", "export default defineNuxtConfig({ vitehub: { auth: false } })", "Auth is disabled"],
    ["nuxt.config.ts", "export default defineNuxtConfig({ $production: { vitehub: { auth: false } } })", "Nuxt environment override $production"],
    ["server/auth.config.ts", serverConfig, "Multiple source server configs"],
    ["app/auth.config.ts", "export default defineClientAuth({ plugins: [twoFactorClient()] })", "only the app's app/auth.client.ts"],
  ])("leaves the app unchanged when a nested layer has %s", async (file, source, message) => {
    const config = "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth', 'vite-hub/nuxt'], extends: ['./layers/feature'], routeRules: { '/api/reports': { auth: 'user' } } })"
    const cwd = await createApp({
      "nuxt.config.ts": config,
      "server/auth.config.ts": serverConfig,
      "layers/feature/nuxt.config.ts": "export default defineNuxtConfig({ extends: ['../../base'] })",
      "base/nuxt.config.ts": "export default defineNuxtConfig({})",
      [`base/${file}`]: source,
    })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow(message)
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(config)
    expect(await readFile(join(cwd, `base/${file}`), "utf8")).toBe(source)
  })

  it.each([
    ["routeRules: { '/api/reports': { auth: { user: { role: 'admin' } } } }", "unsupported auth rule"],
    ["routeRules: { '/api/billing/*': { auth: 'user' } }", "unsupported auth path"],
    ["routeRules: { '/api/reports': { auth: 'guest' } }", "guest-only"],
    ["routeRules: { '/**': { auth: 'user' } }", "unsupported auth path"],
    ["routeRules: { '/team/staff/*': { auth: 'guest' }, '/team/*/members': { auth: 'user' } }", "unsupported auth path"],
    ["routeRules: { '/team/**': { auth: 'user' }, '/team/staff': { auth: { redirectTo: '/login' } } }", "overlap"],
    ["routeRules: { '/team/staff': { auth: { only: 'user', redirectTo: loginPath } } }", "literal redirectTo"],
    ["vitehub: { auth: false }", "Auth is disabled"],
    ["$production: { vitehub: { auth: false } }", "Nuxt environment override $production"],
    ["$env: { staging: { routeRules: { '/api/reports': { auth: 'user' } } } }", "Nuxt environment override $env"],
    ["extends: ['some-remote-layer']", "cannot verify the Auth configuration"],
    ["routeRules: { [loginPath]: { auth: 'user' } }", "routeRules are not a static object"],
  ])("leaves the app unchanged for %s", async (config, message) => {
    const source = `const loginPath = '/sign-in'\nexport default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], ${config} })\n`
    const cwd = await createApp({ "nuxt.config.ts": source, "server/auth.config.ts": serverConfig })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow(message)
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(source)
    expect(await readFile(join(cwd, "server/auth.config.ts"), "utf8")).toBe(serverConfig)
  })

  it("leaves the app unchanged when an extends entry overrides Auth", async () => {
    const config = "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth', 'vite-hub/nuxt'], extends: [['./base', { overrides: { vitehub: { auth: false } } }]], routeRules: { '/api/reports': { auth: 'user' } } })"
    const cwd = await createApp({
      "nuxt.config.ts": config,
      "base/nuxt.config.ts": "export default defineNuxtConfig({})",
      "server/auth.config.ts": serverConfig,
    })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow("extends overrides")
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(config)
    expect(await readFile(join(cwd, "server/auth.config.ts"), "utf8")).toBe(serverConfig)
  })

  it.each([
    ["app/pages/admin.vue", "<script setup>definePageMeta({ auth: { user: { role: 'admin' } } })</script>\n<template><div /></template>", "cannot preserve the page auth options user"],
    ["app/pages/team/[section].vue", "<template><div /></template>", "dynamic page"],
    ["server/auth.config.ts", "export default defineServerAuth({ database: customAdapter })", "return custom storage adapters"],
    ["server/auth.config.ts", "export default defineServerAuth({ ...options })", "without spreads"],
    ["server/auth.config.ts", "export default defineServerAuth(options)", "explicit Auth options"],
    ["server/auth.config.ts", "export default defineServerAuth(function () { return {} })", "arrow function"],
    ["server/auth.config.ts", "export default defineServerAuth({ ['emailAndPassword']: { enabled: true } })", "explicit Auth options"],
    ["server/auth.config.ts", "export default defineServerAuth({ access: { routes: [] } })", "existing access option"],
    ["layers/base/server/auth.config.ts", serverConfig, "Multiple source server configs"],
    ["layers/base/app/auth.config.ts", "export default defineClientAuth({ plugins: [twoFactorClient()] })", "only the app's app/auth.client.ts"],
  ])("does not edit an app with unsupported %s", async (file, source, message) => {
    const config = "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], routeRules: { '/': { auth: 'guest' }, '/api/reports': { auth: 'user' } } })"
    const cwd = await createApp({
      "nuxt.config.ts": config,
      "server/auth.config.ts": serverConfig,
      "app/pages/index.vue": "<template><div /></template>",
      "layers/base/nuxt.config.ts": "export default defineNuxtConfig({})",
      [file]: source,
    })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow(message)
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(config)
    expect(await readFile(join(cwd, file), "utf8")).toBe(source)
  })

  it("emits a plain redirect literal without Nuxt config types in a page", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": `const loginPath = '/sign-in'\nexport default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], routeRules: { '/reports': { auth: { only: 'user', redirectTo: '/sign-in' as typeof loginPath } } } })`,
      "server/auth.config.ts": serverConfig,
      "app/pages/reports.vue": "<template><div /></template>",
    })
    const run = await runCodemod("nuxt-better-auth", { cwd, dryRun: true })
    const page = run.result.edits.find(edit => edit.path === "app/pages/reports.vue")?.after
    expect(page).toContain("definePageMeta({ auth: { only: 'user', redirectTo: '/sign-in' } })")
    expect(page).not.toContain("loginPath")
  })

  it("leaves sign-in, callbacks and the exact health route outside the API guard", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], routeRules: { '/api/health': { auth: false }, '/api/**': { auth: 'user' } } })",
      "server/auth.config.ts": serverConfig,
    })
    const run = await runCodemod("nuxt-better-auth", { cwd, dryRun: true })
    const definition = run.result.edits.find(edit => edit.path === "server/auth.ts")?.after
    expect(definition).toContain("access: { routes: ['/api/**'], public: ['/api/health', '/api/auth/**'] }")
    expect(run.result.edits.find(edit => edit.path === "nuxt.config.ts")?.after).not.toContain("routeRules")
  })

  it("moves a guest redirect into the Auth Definition without API route rules", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], auth: { redirects: { guest: '/dashboard' } } })",
      "server/auth.config.ts": serverConfig,
    })
    const run = await runCodemod("nuxt-better-auth", { cwd, dryRun: true })
    expect(run.result.edits.find(edit => edit.path === "server/auth.ts")?.after).toContain("access: { afterSignIn: '/dashboard' }")
    expect(run.result.edits.find(edit => edit.path === "nuxt.config.ts")?.after).not.toContain("redirects")
  })

  it("leaves the app unchanged when a global redirect is not an app path", async () => {
    const config = "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], auth: { redirects: { login: 'https://example.com/sign-in' } } })"
    const cwd = await createApp({ "nuxt.config.ts": config, "server/auth.config.ts": serverConfig })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow("auth.redirects.login must be a literal app path")
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(config)
  })

  it("does not move a catch-all guard around a custom Auth basePath", async () => {
    const config = "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], routeRules: { '/api/**': { auth: 'user' } } })"
    const definition = "export default defineServerAuth({ basePath: '/api/login' })"
    const cwd = await createApp({ "nuxt.config.ts": config, "server/auth.config.ts": definition })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow("custom Auth basePath")
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(config)
    expect(await readFile(join(cwd, "server/auth.config.ts"), "utf8")).toBe(definition)
  })

  it.each(["getUserSession", "getRequestSession"])("forwards cookies and preserves the optional result of %s", async (helper) => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'] })",
      "server/auth.config.ts": serverConfig,
      "server/api/session.js": `const readSession = (cookie) => ${helper}(cookie)`,
    })
    const run = await runCodemod("nuxt-better-auth", { cwd, dryRun: true })
    const handler = run.result.edits.find(edit => edit.path === "server/api/session.js")?.after
    expect(handler).toBeTypeOf("string")
    const requestHeaders = new Headers()
    const responseHeaders = new Headers({ "set-cookie": "existing=1" })
    const sessionHeaders = new Headers()
    sessionHeaders.append("set-cookie", "updated=1")
    sessionHeaders.append("set-cookie", "other=1")
    const result: unknown = await runInNewContext(`${handler}\nreadSession(event)`, {
      event: { req: { headers: requestHeaders }, res: { headers: responseHeaders } },
      useAuth: () => ({ api: { getSession: (options: unknown) => {
        expect(options).toEqual({ headers: requestHeaders, returnHeaders: true })
        return Promise.resolve({ headers: sessionHeaders, response: null })
      } } }),
    })
    expect(result).toBeNull()
    expect(responseHeaders.getSetCookie()).toEqual(["existing=1", "updated=1", "other=1"])
  })

  it("migrates the Auth configs, route rules, pages, server helpers, and a layer", async () => {
    const input = join(fixtures, "nuxt-better-auth", "input")
    const run = await runCodemod("nuxt-better-auth", { cwd: input, dryRun: true })
    for (const edit of run.result.edits) {
      if (edit.before !== undefined) expect(edit.before).toBe(await readFile(join(input, edit.path), "utf8"))
      if (edit.after !== null) await expect(withVersionPlaceholder(edit.after)).toMatchFileSnapshot(join(fixtures, "nuxt-better-auth", "output", edit.path))
    }
    await expect(formatReport(run)).toMatchFileSnapshot(join(fixtures, "nuxt-better-auth", "output", "report.txt"))
  })

  it("runs after nuxthub in a full migration, and a second run finds nothing", async () => {
    await mkdir(scratch, { recursive: true })
    const cwd = await mkdtemp(join(scratch, "migrate-"))
    await cp(join(fixtures, "nuxt-better-auth", "input"), cwd, { recursive: true })
    const found = await detectCodemods(cwd)
    expect(found.map(entry => entry.codemod.name)).toEqual(["nuxthub", "nuxt-better-auth"])
    const migration = await runMigration({ cwd })
    expect(migration.steps.map(step => `${step.codemod.name}: ${step.error ?? "ok"}`)).toEqual(["nuxthub: ok", "nuxt-better-auth: ok", "nuxt-server-imports: ok"])
    expect(await readFile(join(cwd, "server/auth.ts"), "utf8")).toContain("database: authDatabase()")
    expect(await readFile(join(cwd, "server/api/me.get.ts"), "utf8")).toMatch(/^import \{ useAuth \} from "vite-hub\/auth\/server"\n/)
    expect(formatMigrationReport(migration)).toContain("moved 1 Auth config to server/auth.ts")
    expect(await detectCodemods(cwd)).toEqual([])
  })

  it.each([
    ["$production: { routeRules: { '/**': { headers: { 'x-frame-options': 'DENY' } } } }"],
    ["$env: { staging: { nitro: { routeRules: { '/**': { headers: { 'x-frame-options': 'DENY' } } } }, devtools: { enabled: true } } }"],
  ])("migrates an app whose environment override holds no Auth settings: %s", async (override) => {
    const cwd = await createApp({ "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], ${override} })\n`, "server/auth.config.ts": serverConfig })
    const run = await runCodemod("nuxt-better-auth", { cwd, dryRun: true })
    expect(run.result.summary).toContain("moved 1 Auth config")
    expect(run.result.edits.find(edit => edit.path === "nuxt.config.ts")?.after).toContain(override)
  })

  it.each([
    ["$production: { auth: { redirects: { login: '/other' } } }", "$production sets auth"],
    ["$development: { modules: [] }", "$development sets modules"],
    ["$test: { nitro: { routeRules: { '/admin': { auth: false } } } }", "$test sets nitro.routeRules"],
    ["$production: { routeRules: sharedRules }", "$production cannot be read completely"],
    ["$production: { ...shared }", "$production cannot be read completely"],
    ["$env: environments", "$env cannot be read completely"],
  ])("leaves the app unchanged for the environment override %s", async (override, message) => {
    const source = `export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], ${override} })\n`
    const cwd = await createApp({ "nuxt.config.ts": source, "server/auth.config.ts": serverConfig })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow(`Nuxt environment override ${message}`)
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(source)
  })

  const packageLayer = (files: Record<string, string>) => Object.fromEntries(Object.entries({
    "package.json": JSON.stringify({ name: "@acme/ui-layer", main: "./nuxt.config.ts" }),
    "nuxt.config.ts": "export default defineNuxtConfig({ $production: { routeRules: { '/**': { headers: { 'x-frame-options': 'DENY' } } } } })\n",
    ...files,
  }).map(([file, code]) => [`node_modules/@acme/ui-layer/${file}`, code]))

  it("migrates an app that extends a package layer without Auth settings, and leaves the layer unchanged", async () => {
    const page = "<template><div /></template>\n"
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ extends: ['@acme/ui-layer'], modules: ['@nuxtjs/better-auth'], routeRules: { '/admin': { auth: 'user' } } })\n",
      "server/auth.config.ts": serverConfig,
      "app/pages/admin.vue": page,
      ...packageLayer({ "app/pages/about.vue": page, "server/api/ping.ts": "export default defineEventHandler(() => 'pong')\n" }),
    })
    const run = await runCodemod("nuxt-better-auth", { cwd })
    expect(run.result.summary).toContain("moved 1 Auth config to server/auth.ts and 1 auth route rule")
    expect(run.result.edits.map(edit => edit.path).filter(path => path.includes("node_modules"))).toEqual([])
    const migration = await runMigration({ cwd: await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ extends: ['@acme/ui-layer'], modules: ['@nuxtjs/better-auth'] })\n",
      "package.json": JSON.stringify({ dependencies: { "@nuxtjs/better-auth": "^0.0.10", "nuxt": "^4.7.1", "nitro": "^3.0.0" } }),
      "server/auth.config.ts": serverConfig,
      ...packageLayer({}),
    }), dryRun: true })
    expect(migration.steps.map(step => `${step.codemod.name}: ${step.error ?? "ok"}`)).toContain("nuxt-better-auth: ok")
  })

  it.each([
    ["nuxt.config.ts", "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'] })\n", "node_modules/@acme/ui-layer: This layer holds Auth settings or code that the migration changes (node_modules/@acme/ui-layer/nuxt.config.ts)"],
    ["nuxt.config.ts", "export default defineNuxtConfig({ routeRules: { '/admin': { auth: false } } })\n", "node_modules/@acme/ui-layer/nuxt.config.ts)"],
    ["nuxt.config.ts", "export default defineNuxtConfig({ $production: { vitehub: { auth: false } } })\n", "node_modules/@acme/ui-layer/nuxt.config.ts:1: Nuxt environment override $production sets vitehub"],
    ["nuxt.config.ts", "export default defineNuxtConfig({ extends: ['@acme/missing'] })\n", "cannot verify the Auth configuration of the extends entry \"@acme/missing\""],
    ["nuxt.config.ts", "export default defineNuxtConfig(options)\n", "could not read this layer config"],
    ["app/pages/admin.vue", "<template><div /></template>\n", "This layer holds Auth settings or code that the migration changes (node_modules/@acme/ui-layer/app/pages/admin.vue)"],
    ["server/api/me.ts", "export default defineEventHandler(event => requireUserSession(event))\n", "node_modules/@acme/ui-layer/server/api/me.ts)"],
    ["server/auth.config.ts", serverConfig, "Multiple source server configs"],
  ])("leaves the app unchanged when a package layer has Auth settings in %s", async (file, source, message) => {
    const config = "export default defineNuxtConfig({ extends: ['@acme/ui-layer'], modules: ['@nuxtjs/better-auth'], routeRules: { '/admin': { auth: 'user' } } })\n"
    const cwd = await createApp({ "nuxt.config.ts": config, "server/auth.config.ts": serverConfig, "app/pages/admin.vue": "<template><div /></template>\n", ...packageLayer({ [file]: source }) })
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow(message)
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe(config)
    expect(await readFile(join(cwd, "node_modules/@acme/ui-layer", file), "utf8")).toBe(source)
  })

  it.each(["@acme/ui-layer", "@acme/ui-layer/custom"])("checks the exact export for %s instead of main or a neighboring config", async (source) => {
    const cwd = await createApp({
      "nuxt.config.ts": `export default defineNuxtConfig({ extends: ['${source}'], modules: ['@nuxtjs/better-auth'] })`,
      "server/auth.config.ts": serverConfig,
      ...packageLayer({
        "package.json": JSON.stringify({ main: "./nuxt.config.ts", exports: { ".": "./published/custom.mjs", "./custom": "./published/custom.mjs" } }),
        "published/nuxt.config.ts": "export default defineNuxtConfig({})",
        "published/custom.mjs": "export default defineNuxtConfig({ routeRules: { '/api/reports': { auth: 'user' } } })",
      }),
    })
    await expect(runCodemod("nuxt-better-auth", { cwd, dryRun: true })).rejects.toThrow("published/custom.mjs)")
  })

  it("keeps an automatically discovered layer read-only when it is also a package", async () => {
    const config = "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'] })"
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ extends: ['@acme/ui-layer'] })",
      "server/auth.config.ts": serverConfig,
      "layers/ui/package.json": JSON.stringify({ name: "@acme/ui-layer", main: "./nuxt.config.ts" }),
      "layers/ui/nuxt.config.ts": config,
    })
    await mkdir(join(cwd, "node_modules/@acme"), { recursive: true })
    await symlink(join(cwd, "layers/ui"), join(cwd, "node_modules/@acme/ui-layer"), "junction")
    await expect(runCodemod("nuxt-better-auth", { cwd })).rejects.toThrow("does not edit a layer that extends names by package")
    expect(await readFile(join(cwd, "layers/ui/nuxt.config.ts"), "utf8")).toBe(config)
  })

  it("reports independent blockers in options and route rules", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": `export default defineNuxtConfig({
        extends: ['@acme/missing'],
        modules: [['@nuxtjs/better-auth', options]],
        vitehub: options,
        auth: { clientOnly: true },
        routeRules: { '/api/one': { auth: 'guest' }, '/api/two': { auth: 'guest' } },
        nitro: { routeRules: { '/api/three': { auth: 'guest' } } },
      })`,
      "server/auth.config.ts": serverConfig,
    })
    const error = await runCodemod("nuxt-better-auth", { cwd }).catch((error: Error) => error.message)
    expect(error).toContain("The codemod found 7 blockers and changed nothing:")
    for (const blocker of ["@acme/missing", "literal module options", "sets vitehub options", "clientOnly", "/api/one", "/api/two", "/api/three"]) expect(error).toContain(blocker)
  })

  it("names every blocker in one run", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({\n  extends: ['@acme/missing'],\n  modules: ['@nuxtjs/better-auth'],\n  hooks: {},\n  $production: { auth: {} },\n  routeRules: { '/api/billing/*': { auth: 'user' } },\n})\n",
      "server/auth.config.ts": "export default defineServerAuth({ ...options })\n",
    })
    const error = await runCodemod("nuxt-better-auth", { cwd }).catch((error: Error) => error.message)
    expect(error).toContain("The codemod found 5 blockers and changed nothing:")
    for (const [index, blocker] of ["nuxt.config.ts:2: The codemod cannot verify the Auth configuration", "nuxt.config.ts:5: Nuxt environment override $production sets auth", "custom Nuxt directories or hooks", "nuxt.config.ts:6: Found an unsupported auth path", "without spreads"].entries()) {
      expect(error).toContain(`  ${index + 1}. `)
      expect(error).toContain(blocker)
    }
  })

  it("detects the module in a local layer only", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({\n  extends: ['./feature'],\n})\n",
      "feature/nuxt.config.ts": "export default defineNuxtConfig({ extends: ['../base'] })\n",
      "base/nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'] })\n",
      "base/server/auth.config.ts": serverConfig,
    })
    expect((await detectCodemods(cwd)).map(entry => entry.codemod.name)).toContain("nuxt-better-auth")
    const run = await runCodemod("nuxt-better-auth", { cwd, dryRun: true })
    const paths = run.result.edits.map(edit => `${edit.path}${edit.after === null ? " (deleted)" : ""}`)
    expect(paths).toEqual(expect.arrayContaining(["nuxt.config.ts", "base/nuxt.config.ts", "base/server/auth.config.ts (deleted)", "base/server/auth.ts"]))
    expect(run.result.edits.find(edit => edit.path === "nuxt.config.ts")?.after).toContain("modules: ['vite-hub/nuxt'],")
    expect(run.result.edits.find(edit => edit.path === "base/nuxt.config.ts")?.after).not.toContain("better-auth")
  })

  it("rewrites a callback context identifier and keeps requestOrigin", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'], vitehub: { host: 'node', database: true } })\n",
      "server/auth.config.ts": "export default defineServerAuth((ctx) => ({\n  appName: ctx.runtimeConfig.public.appName,\n  trustedOrigins: [ctx.requestOrigin],\n}))\n",
    })
    const run = await runCodemod("nuxt-better-auth", { cwd, dryRun: true })
    const definition = run.result.edits.find(edit => edit.path === "server/auth.ts")?.after
    expect(definition).toBe([
      "import { defineAuth } from \"vite-hub/auth\"",
      "import { useRuntimeConfig } from \"nitro/runtime-config\"",
      "import { authDatabase } from \"vite-hub/auth/database\"",
      "",
      "export default defineAuth((ctx) => ({",
      "  database: authDatabase(),",
      "  appName: useRuntimeConfig().public.appName,",
      "  trustedOrigins: [ctx.requestOrigin],",
      "}))",
      "",
    ].join("\n"))
  })

  it("stops without edits when no server config can move", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxtjs/better-auth'] })\n",
      "server/auth.config.ts": "export default createConfig()\n",
    })
    await expect(runCodemod("nuxt-better-auth", { cwd, dryRun: true })).rejects.toThrow("No server/auth.config.ts with defineServerAuth() could be moved")
  })
})

describe("nuxt-better-auth route matching", () => {
  it.each([
    ["index.vue", "/"],
    ["dashboard/index.vue", "/dashboard"],
    ["dashboard/[id].vue", "/dashboard/:id"],
    ["(marketing)/about.vue", "/about"],
    ["docs/[...slug].vue", "/docs/**"],
  ])("maps %s to %s", (file, route) => {
    expect(pageRoute(file)).toBe(route)
  })

  it("matches whole path segments", () => {
    expect(pathMatches("/app/**", "/app")).toBe(true)
    expect(pathMatches("/app/**", "/app/settings")).toBe(true)
    expect(pathMatches("/app/**", "/apple")).toBe(false)
    expect(pathMatches("/app", "/app/settings")).toBe(false)
  })
})
