import { cp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import ts from "typescript"
import { describe, expect, it, onTestFinished } from "vitest"
import { createServer, mergeConfig, optimizeDeps, resolveConfig } from "vite"
import { discoverDatabaseDefinitions, resolveDBViteConfig } from "@vite-hub/database/config"
import { collectDatabaseContributions, hubDatabase } from "@vite-hub/database/vite"
import { ownModule } from "@vite-hub/internal/build/paths"
import { VITEHUB_NUXT_AUTH_DISCOVERY, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"

import { AUTH_ABILITIES_ID, AUTH_CLIENT_ID, AUTH_DEFINITION_ID, AUTH_SERVER_ID, createAuthNitroConfig, hubAuth, usesAuthDatabase } from "../src/vite.ts"
import { tempDir, writeAuthFile, writeFiles } from "./support/temp-dir.ts"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const clientRequestPlugin = ownModule(import.meta.url, "runtime/client-request-plugin")
const RESOLVED_AUTH_ABILITIES_ID = "\0virtual:vitehub/auth/abilities"
const RESOLVED_AUTH_CLIENT_ID = "\0virtual:vitehub/auth/client"
const createTempProject = () => tempDir("vitehub-auth-vite-")
const writeAuth = (root: string, path = "server/auth.ts", body?: readonly string[]) => writeAuthFile(root, body, path)

async function writeProjectFile(root: string, path: string, content: string): Promise<string> {
  await writeFiles(root, { [path]: content })
  return join(root, path)
}

async function resolvePluginConfig(plugin: ReturnType<typeof hubAuth>, root: string, plugins: Array<{ name: string }> = [], mode = "development"): Promise<void> {
  await (plugin.configResolved as unknown as (config: { plugins: Array<{ name: string }>; root: string; mode: string }) => Promise<void>)({ plugins, root, mode })
}

async function setupAuth(options: { body?: string[]; mode?: string; path?: string; plugin?: ReturnType<typeof hubAuth>; plugins?: Array<{ name: string }> } = {}) {
  const root = await createTempProject()
  const definition = await writeAuth(root, options.path, options.body)
  const plugin = options.plugin ?? hubAuth()
  await resolvePluginConfig(plugin, root, options.plugins, options.mode)
  return { definition, plugin, root }
}

function resolveAuthModule(plugin: ReturnType<typeof hubAuth>, id: string): string | undefined {
  return (plugin.resolveId as { handler: (id: string) => string | undefined }).handler(id)
}

function loadAuthModule(plugin: ReturnType<typeof hubAuth>, id: string): string | undefined {
  return (plugin.load as { handler: (id: string) => string | undefined }).handler(id)
}

const loadAuthDefinition = (plugin: ReturnType<typeof hubAuth>) => loadAuthModule(plugin, `\0${AUTH_DEFINITION_ID}`)
const loadAuthServer = (plugin: ReturnType<typeof hubAuth>) => loadAuthModule(plugin, `\0${AUTH_SERVER_ID}`)

function readGenerated(root: string, ...parts: string[]): Promise<string> {
  return readFile(join(root, ".vitehub", ...parts), "utf8")
}

function mergedPluginConfig(plugin: ReturnType<typeof hubAuth>, input: { root: string }) {
  return mergeConfig(input, (plugin.config as (config: { root: string }) => Record<string, unknown>)(input))
}

describe("hubAuth", () => {
  it("loads app rules and client options in the browser when a non-linked Auth package is dependency-optimized", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    await writeFiles(root, {
      "shared/abilities.ts": 'export default { "app.rule": Object.assign(() => true, { guest: true }) }\n',
      "index.html": '<script type="module" src="/main.js"></script>',
      "main.js": 'import { AuthPermission, useAbility } from "@vite-hub/auth/vue"; console.log(AuthPermission, useAbility)',
    })
    const installed = join(root, "node_modules/@vite-hub/auth")
    await mkdir(installed, { recursive: true })
    await cp(join(packageRoot, "dist"), join(installed, "dist"), { recursive: true })
    await cp(join(packageRoot, "package.json"), join(installed, "package.json"))
    for (const dependency of ["vue", "better-auth", "nostics"]) {
      await symlink(await realpath(join(packageRoot, "node_modules", dependency)), join(root, "node_modules", dependency), "dir")
    }
    const server = await createServer({ root, configFile: false, logLevel: "silent", plugins: [hubAuth()], server: { host: "127.0.0.1", port: 0, watch: null } })
    await server.listen()
    onTestFinished(() => server.close())
    const metadata = await optimizeDeps(server.config, true)
    expect(metadata.optimized).not.toHaveProperty("@vite-hub/auth/vue")
    expect(Object.keys(metadata.optimized).some(id => id.includes("better-auth/vue"))).toBe(true)
    const entry = await server.transformRequest("/main.js")
    expect(entry?.code).toContain("/node_modules/@vite-hub/auth/dist/vue.js")
    const origin = server.resolvedUrls!.local[0]!
    const vue = await (await fetch(new URL("/node_modules/@vite-hub/auth/dist/vue.js", origin))).text()
    const virtualImports = [...vue.matchAll(/["'](\/@id\/[^"']+)["']/g)].map(match => match[1]!)
    expect(virtualImports).toHaveLength(2)
    const [rules, client] = await Promise.all(virtualImports.map(url => fetch(new URL(url, origin))))
    expect([rules!.status, client!.status]).toEqual([200, 200])
    expect(await rules!.text()).toContain("/shared/abilities.ts")
    expect(await client!.text()).toContain("export const extensions = []")
    expect((await server.ssrLoadModule(AUTH_ABILITIES_ID)).default["app.rule"](null)).toBe(true)
  }, 30_000)

  it("filters resolveId and load to the Auth virtual modules", () => {
    const plugin = hubAuth()
    const resolveFilter = (plugin.resolveId as { filter: { id: RegExp } }).filter.id
    const loadFilter = (plugin.load as { filter: { id: RegExp } }).filter.id

    expect([AUTH_ABILITIES_ID, AUTH_CLIENT_ID, AUTH_DEFINITION_ID, AUTH_SERVER_ID, "#vitehub/auth/other", "/app/server/auth.ts"].map(id => resolveFilter.test(id))).toEqual([true, true, true, true, false, false])
    expect([RESOLVED_AUTH_ABILITIES_ID, RESOLVED_AUTH_CLIENT_ID, `\0${AUTH_DEFINITION_ID}`, `\0${AUTH_SERVER_ID}`, `\0${AUTH_ABILITIES_ID}`, AUTH_SERVER_ID, "/app/server/auth.ts"].map(id => loadFilter.test(id))).toEqual([true, true, true, true, false, false, false])
  })

  it("serves a stable virtual Auth Definition module", async () => {
    const { definition, plugin } = await setupAuth()

    expect(resolveAuthModule(plugin, AUTH_DEFINITION_ID)).toBe(`\0${AUTH_DEFINITION_ID}`)
    expect(loadAuthDefinition(plugin)).toContain(`import definition from ${JSON.stringify(definition)}`)
    expect(loadAuthDefinition(plugin)).toContain('export { useNitroApp as getAuthApp } from "nitro/app"')
  })

  it("serves the Auth Definition without Nitro in test mode", async () => {
    const { definition, plugin } = await setupAuth({ mode: "test" })

    const source = loadAuthDefinition(plugin)
    expect(source).toContain(`import definition from ${JSON.stringify(definition)}`)
    expect(source).toContain("export const getAuthApp = () => undefined")
    expect(source).not.toContain('"nitro/app"')
  })

  it("serves an empty virtual module when no Auth Definition exists", async () => {
    const root = await createTempProject()
    const plugin = hubAuth()
    await resolvePluginConfig(plugin, root)

    expect(loadAuthDefinition(plugin)).toBe("export const definition = undefined\nexport const getAuthApp = () => undefined\nexport default definition\n")
  })

  it("serves a stable virtual Auth server helper module", async () => {
    const { plugin, root } = await setupAuth()

    expect(resolveAuthModule(plugin, AUTH_SERVER_ID)).toBe(`\0${AUTH_SERVER_ID}`)
    expect(loadAuthServer(plugin)).toContain(`export * from "@vite-hub/auth/server"`)
    expect(loadAuthServer(plugin)).toContain(`export { createAuthAccessHandler, findVerifiedAuthUserId, sendSessionCookies } from "@vite-hub/auth/internal/server"`)
    expect(loadAuthServer(plugin)).not.toContain(`export * from "@vite-hub/auth/internal/server"`)
    expect(loadAuthServer(plugin)).toContain(`export { default } from "@vite-hub/auth/server"`)
    await expect(readGenerated(root, "types", "auth-server.d.ts")).resolves.toContain("declare module \"#vitehub/auth/server\"")
  })

  it("serves shared/abilities.ts to the server and the app, and registers its type", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    const abilities = await writeProjectFile(root, "shared/abilities.ts", "export default {}\n")

    const plugin = hubAuth()
    await resolvePluginConfig(plugin, root)

    expect(resolveAuthModule(plugin, AUTH_ABILITIES_ID)).toBe(RESOLVED_AUTH_ABILITIES_ID)
    expect(loadAuthModule(plugin, RESOLVED_AUTH_ABILITIES_ID)).toBe(`export { default } from ${JSON.stringify(abilities)}\n`)
    expect(await readGenerated(root, "types", "auth.d.ts")).toContain("interface AuthRegistry { definition: typeof import(\"../../server/auth.js\").default; abilities: typeof import(\"../../shared/abilities.js\").default }")
  })

  it.each(["shared/abilities.ts", "shared/abilities.mts", "layers/base/shared/abilities.ts"])("reloads added and removed rules from %s in dev", async (path) => {
    const root = await createTempProject()
    await writeAuth(root)
    const abilities = join(root, path)
    await mkdir(dirname(abilities), { recursive: true })
    const plugin = hubAuth()
    const discovery = { [VITEHUB_SERVER_DIRS]: [join(root, "server"), join(root, "layers/base/server")] }
    const server = await createServer({
      ...discovery,
      configFile: false,
      logLevel: "silent",
      plugins: [plugin],
      root,
      server: { watch: null },
    })
    onTestFinished(() => server.close())
    expect((await server.ssrLoadModule(AUTH_ABILITIES_ID)).default).toEqual({})
    const snapshot = async () => ({
      rules: Object.keys((await server.ssrLoadModule(AUTH_ABILITIES_ID)).default),
      typed: (await readFile(join(root, ".vitehub/types/auth.d.ts"), "utf8")).includes("; abilities:"),
    })

    await writeFile(abilities, 'export default { "posts.edit": () => true }\n')
    server.watcher.emit("add", abilities)
    await expect.poll(snapshot, { timeout: 5000 }).toEqual({ rules: ["posts.edit"], typed: true })
    expect(plugin.api.getConfig()?.abilities).toBe(abilities)

    await rm(abilities)
    server.watcher.emit("unlink", abilities)
    await expect.poll(snapshot, { timeout: 5000 }).toEqual({ rules: [], typed: false })
    expect(plugin.api.getConfig()?.abilities).toBeUndefined()
  }, 15_000)

  it("serves no rules without shared/abilities.ts or without an Auth Definition", async () => {
    const { plugin } = await setupAuth()
    expect(loadAuthModule(plugin, RESOLVED_AUTH_ABILITIES_ID)).toBe("export default {}\n")

    const withoutAuth = await createTempProject()
    await writeProjectFile(withoutAuth, "shared/abilities.ts", "export default {}\n")
    const unused = hubAuth()
    await resolvePluginConfig(unused, withoutAuth)
    expect(loadAuthModule(unused, RESOLVED_AUTH_ABILITIES_ID)).toBe("export default {}\n")
  })

  it("writes generated files at the project root when Vite runs from app/", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "app"))
    await writeFile(join(root, "package.json"), "{}")
    await writeAuth(root)

    await resolvePluginConfig(hubAuth(), join(root, "app"))

    await expect(readGenerated(root, "types", "auth-server.d.ts")).resolves.toContain("declare module \"#vitehub/auth/server\"")
    await expect(readGenerated(root, "auth", "route.ts")).resolves.toContain("#vitehub/auth/server")
    await expect(readGenerated(join(root, "app"), "auth", "route.ts")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each(["server/auth.ts", "server.auth.ts"])("discovers app/%s while generating project-root handlers", async (path) => {
    const root = await createTempProject()
    const appRoot = join(root, "app")
    await writeFile(join(root, "package.json"), "{}")
    const definition = await writeAuth(appRoot, path, ["  access: { routes: ['/private/**'] },"])
    const plugin = hubAuth()
    const config = await resolveConfig({ configFile: false, plugins: [plugin], root: appRoot }, "serve")

    expect(loadAuthDefinition(plugin)).toContain(JSON.stringify(definition))
    expect(plugin.api.refresh()?.definition.handler).toBe(definition)
    expect(config).toMatchObject({
      nitro: { handlers: expect.arrayContaining([
        { handler: join(root, ".vitehub/auth/route.ts"), lazy: true, route: "/api/auth/**" },
        { handler: join(root, ".vitehub/auth/access-middleware.ts"), middleware: true, route: "/**" },
      ]) },
    })
    await expect(readGenerated(root, "auth", "access-middleware.ts")).resolves.toContain("/private/**")
    await expect(readGenerated(appRoot, "auth", "route.ts")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("uses a configured package base in generated Auth runtime and type imports", async () => {
    const { plugin, root } = await setupAuth({ plugin: hubAuth(undefined, { importBase: "vite-hub/auth" }), plugins: [{ name: "@vite-hub/env/vite" }] })

    expect(loadAuthServer(plugin)).toContain("from \"vite-hub/auth/server\"")
    expect(loadAuthServer(plugin)).not.toContain("@vite-hub/auth")
    const ambientTypes = await readGenerated(root, "types", "auth.d.ts")
    const serverTypes = await readGenerated(root, "types", "auth-server.d.ts")
    expect(ambientTypes).toContain("namespace ViteHub")
    expect(ambientTypes + serverTypes).not.toContain("@vite-hub/auth")
    expect(serverTypes).toContain("from \"vite-hub/auth/server\"")
    expect(serverTypes).not.toContain("from \"@vite-hub/auth/server\"")
  })

  it("registers the Auth Definition type in the generated declarations", async () => {
    const { root } = await setupAuth()

    const ambientTypes = await readGenerated(root, "types", "auth.d.ts")
    expect(ambientTypes).toContain("interface AuthRegistry { definition: typeof import(\"../../server/auth.js\").default }")
    const session = "Pick<import(\"@vite-hub/auth\").AuthAuthorization<{ definition: typeof import(\"../../server/auth.js\").default }>, \"user\" | \"session\">"
    expect(ambientTypes).toContain(`interface AuthRegistry { sessionResult: ${session} }`)
  })

  it("types useAuth(event).api with the plugins of server/auth.ts through the generated declarations", async () => {
    await mkdir(join(packageRoot, ".vitest-tmp"), { recursive: true })
    const root = await tempDir("use-auth-", join(packageRoot, ".vitest-tmp"))
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }))
    const definitionOptions = [
      "  appName: 'ViteHub',",
      "  user: { additionalFields: { plan: { type: 'string', required: true } } },",
      "  plugins: [admin(), organization()],",
      "  session: { additionalFields: { region: { type: 'string', required: true } } },",
      "  access: { routes: [{ route: '/admin', authorize: ({ user }) => user.role === 'admin' }] },",
      "  events: { store, authorize: ({ user }) => user.role === 'admin' },",
    ]
    await writeAuth(root, "server/auth.ts", definitionOptions)
    const definitionFile = join(root, "server/auth.ts")
    const definitionImports = "import { admin, organization, customSession } from 'better-auth/plugins'\nimport type { AuthEventStore } from '@vite-hub/auth'\ndeclare const store: AuthEventStore\n"
    await writeFile(definitionFile, definitionImports + await readFile(definitionFile, "utf8"))
    await writeFile(join(root, "server/route.ts"), [
      "import { defineAuth } from '@vite-hub/auth'",
      "import { requireAuth, requireAuthorization, useAuth, withAuth, withAuthorization, withAnonymousAuthorization } from '@vite-hub/auth/server'",
      "import type { AccessAuthorize } from '@vite-hub/runtime'",
      "import type { ConsoleAuthorizeContext } from '../../../../vite-hub/src/console/auth-types.ts'",
      "import type { H3Event } from 'h3'",
      "export async function handler(event: H3Event) {",
      "  const auth = useAuth(event)",
      "  await auth.api.banUser({ body: { userId: 'user-1' }, headers: event.req.headers })",
      "  await auth.api.createOrganization({ body: { name: 'Acme', slug: 'acme' }, headers: event.req.headers })",
      "  // @ts-expect-error The Definition has no such plugin endpoint.",
      "  void auth.api.notAnEndpoint",
      "  const { user, session } = await requireAuth(event)",
      "  const role: string | null | undefined = user.role",
      "  const plan: string = user.plan",
      "  const impersonatedBy: string | null | undefined = session.impersonatedBy",
      "  // @ts-expect-error The user has no such field.",
      "  void user.notAField",
      "  const other = defineAuth({ database: 'memory' })",
      "  const broad = (value: unknown) => true",
      "  const appPolicy: AccessAuthorize = ({ user }) => typeof user.plan === 'string'",
      "  // @ts-expect-error The explicit Definition may not satisfy an app policy that requires plan.",
      "  await requireAuthorization(event, appPolicy, other)",
      "  // @ts-expect-error The explicit Definition does not guarantee the app's plan.",
      "  const explicitPlan: string = (await requireAuth(event, other)).user.plan",
      "  // @ts-expect-error The explicit Definition does not guarantee the app's plan.",
      "  const authorizedPlan: string = (await requireAuthorization(event, true, other)).user.plan",
      "  withAuth((_, auth) => {",
      "    // @ts-expect-error The explicit Definition does not guarantee the app's plan.",
      "    return auth.user.plan.toUpperCase()",
      "  }, other)",
      "  withAuthorization(({ user }) => {",
      "    // @ts-expect-error The explicit Definition does not guarantee the app's plan.",
      "    return user.plan.toUpperCase() === 'PRO'",
      "  }, broad, other)",
      "  withAnonymousAuthorization(({ user }) => {",
      "    // @ts-expect-error The explicit Definition does not guarantee the app's plan.",
      "    return user?.plan.toUpperCase() === 'PRO'",
      "  }, broad, other)",
      "  return [plan, role, impersonatedBy, explicitPlan, authorizedPlan]",
      "}",
      "export const admins = withAuthorization(({ user, session }) => {",
      "  const plan: string = user.plan",
      "  const region: string | undefined = session.region",
      "  // @ts-expect-error API-key sessions can omit additional fields.",
      "  const required: string = session.region",
      "  return user.role === 'admin' && plan === region && region === required",
      "}, () => 'ok')",
      "export function consolePolicy(context: ConsoleAuthorizeContext) {",
      "  if (context.via !== 'console') return false",
      "  // @ts-expect-error Signed Console users do not have the app's plan.",
      "  const plan: string = context.user.plan",
      "  return context.user.id === plan",
      "}",
      "",
    ].join("\n"))

    const diagnosticsFor = (files: string[]) => {
      const { config } = ts.readConfigFile(join(packageRoot, "tsconfig.json"), ts.sys.readFile)
      const { options } = ts.parseJsonConfigFileContent(config, ts.sys, packageRoot)
      options.paths = { ...options.paths, "@vite-hub/auth": [join(packageRoot, "src/index.ts")] }
      const program = ts.createProgram(files, { ...options, noEmit: true, rootDir: undefined, skipLibCheck: true })
      return ts.getPreEmitDiagnostics(program)
        .filter(diagnostic => diagnostic.file?.fileName.startsWith(root))
        .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
    }

    const withoutRegistry = diagnosticsFor([join(root, "server/route.ts")]).join("\n")
    expect(withoutRegistry).toMatch(/banUser/)
    expect(withoutRegistry).toMatch(/Type 'unknown' is not assignable/)
    expect(withoutRegistry).toMatch(/Unused '@ts-expect-error' directive/)

    await resolvePluginConfig(hubAuth(), root)
    const consumerFiles = [join(root, ".vitehub/types/auth.d.ts"), join(root, "server/route.ts")]
    expect(diagnosticsFor(consumerFiles)).toEqual([])

    const resolver = (await readFile(definitionFile, "utf8")).replace("defineAuth({", "defineAuth(() => ({").replace("\n})", "\n}))")
    await writeFile(definitionFile, resolver)
    expect(diagnosticsFor(consumerFiles)).toEqual([])

    const customDefinition = (project: string) => definitionImports + [
      "import { defineAuth } from '@vite-hub/auth'",
      "import type { BetterAuthOptions } from 'better-auth'",
      "const options = {",
      ...definitionOptions.slice(0, 4),
      "} satisfies BetterAuthOptions",
      `export default defineAuth({ ...options, plugins: [...options.plugins, customSession(async ({ user, session }) => (${project}), options)] })`,
    ].join("\n")
    await writeFile(definitionFile, customDefinition("{ user, session }"))
    expect(diagnosticsFor(consumerFiles)).toEqual([])

    await writeFile(definitionFile, customDefinition("{ user: { id: user.id }, session: { id: session.id } }"))
    await writeFile(join(root, "server/route.ts"), [
      "import { requireAuth } from '@vite-hub/auth/server'",
      "export async function handler(request: Request) {",
      "  const { user, session } = await requireAuth(request)",
      "  // @ts-expect-error The projection removes plan.",
      "  void user.plan",
      "  // @ts-expect-error The projection removes role.",
      "  void user.role",
      "  // @ts-expect-error The projection removes expiresAt.",
      "  void session.expiresAt",
      "  return [user.id, session.id]",
      "}",
    ].join("\n"))
    expect(diagnosticsFor(consumerFiles)).toEqual([])
  }, 120_000)

  it("serves the app's auth.client.ts as the default client's options and registers its type", async () => {
    const root = await createTempProject()
    const appRoot = join(root, "app")
    await writeFile(join(root, "package.json"), "{}")
    await writeAuth(root)
    const client = await writeProjectFile(root, "app/auth.client.ts", "import { defineAuthClient } from '@vite-hub/auth/vue'\nexport default defineAuthClient({ plugins: [] })\n")

    const plugin = hubAuth()
    await resolvePluginConfig(plugin, appRoot)

    expect(resolveAuthModule(plugin, AUTH_CLIENT_ID)).toBe(RESOLVED_AUTH_CLIENT_ID)
    expect(loadAuthModule(plugin, RESOLVED_AUTH_CLIENT_ID)).toBe([
      `import options from ${JSON.stringify(client)}`,
      "export default options",
      "export const extensions = []",
      "",
    ].join("\n"))
    expect(await readGenerated(root, "types", "auth.d.ts")).toContain("interface AuthRegistry { definition: typeof import(\"../../server/auth.js\").default; client: typeof import(\"../../app/auth.client.js\").default }")
  })

  it("feeds the parts of a Nuxt layer to the runtime, the types, the client, and inspection", async () => {
    const root = await createTempProject()
    const appRoot = join(root, "app")
    const layer = join(root, "layers/payments")
    await writeFile(join(root, "package.json"), "{}")
    const definition = await writeAuth(root)
    const extension = await writeProjectFile(layer, "server/auth.extend.ts", "import { extendAuth } from '@vite-hub/auth'\nexport default extendAuth({ plugins: [{ id: 'billing', schema: { user: { fields: { polarCustomerId: { type: 'string', required: false } } } } }] })\n")
    const clientExtension = await writeProjectFile(layer, "app/auth.client.extend.ts", "import { extendAuthClient } from '@vite-hub/auth/vue'\nexport default extendAuthClient({ plugins: [billingClient()] })\n")
    await mkdir(appRoot)

    const plugin = hubAuth()
    ;(plugin.config as (config: object) => unknown)({
      root: appRoot,
      [VITEHUB_SERVER_DIRS]: [join(root, "server"), join(layer, "server")],
      [VITEHUB_NUXT_AUTH_DISCOVERY]: { appDir: appRoot, layerAppDirs: [join(layer, "app")], layerAliases: {} },
    })
    await resolvePluginConfig(plugin, appRoot)

    expect(loadAuthDefinition(plugin)).toContain([
      `import authDefinition from ${JSON.stringify(definition)}`,
      `import extension0 from ${JSON.stringify(extension)}`,
      `import { applyAuthExtensions } from "@vite-hub/auth/runtime/server"`,
      `const definition = applyAuthExtensions(authDefinition, "server/auth.ts", [{ file: "layers/payments/server/auth.extend.ts", extension: extension0 }])`,
    ].join("\n"))
    expect(resolveAuthModule(plugin, AUTH_CLIENT_ID)).toBe(RESOLVED_AUTH_CLIENT_ID)
    expect(loadAuthModule(plugin, RESOLVED_AUTH_CLIENT_ID)).toBe([
      "const options = undefined",
      `import extension0 from ${JSON.stringify(clientExtension)}`,
      "export default options",
      `export const extensions = [{ file: "layers/payments/app/auth.client.extend.ts", extension: extension0 }]`,
      "",
    ].join("\n"))
    const extended = `import("@vite-hub/auth").ExtendedAuthDefinition<typeof import("../../server/auth.js").default, [typeof import("../../layers/payments/server/auth.extend.js").default]>`
    const ambientTypes = await readGenerated(root, "types", "auth.d.ts")
    expect(ambientTypes).toContain(`interface AuthRegistry { definition: ${extended}; client: import("@vite-hub/auth/vue").ExtendedAuthClientOptions<{}, [typeof import("../../layers/payments/app/auth.client.extend.js").default]> }`)
    expect(ambientTypes).toContain(`AuthAuthorization<{ definition: ${extended} }>`)
    const inspect = plugin.vitehub?.inspect
    expect(typeof inspect === "function" && (await inspect())?.definitions?.[0]?.list()).toEqual([
      { fields: [], file: "server/auth.ts", name: "default", source: "server-auth" },
      { fields: [{ label: "Plugins", value: "billing" }, { label: "Fields", value: "user.polarCustomerId" }], file: "layers/payments/server/auth.extend.ts", name: "default", source: "server-auth-extend" },
      { fields: [{ label: "Plugins", value: "billingClient()" }], file: "layers/payments/app/auth.client.extend.ts", name: "default", source: "auth-client-extend" },
    ])
  })

  it("keeps the Vue client out of dependency prebundling when the app has auth.client.ts", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    await writeFile(join(root, "auth.client.ts"), "export default {}\n")
    expect((hubAuth().config as (config: { root: string }) => { optimizeDeps?: unknown })({ root }).optimizeDeps).toEqual({
      exclude: ["@vite-hub/auth", "vite-hub/auth"],
      include: ["@vite-hub/auth > better-auth/vue"],
    })
  })

  it.each([[undefined], [false] as const])("serves no client options without auth.client.ts or with Auth %j", async (options) => {
    const root = await createTempProject()
    await writeAuth(root)
    if (options === false) await writeFile(join(root, "auth.client.ts"), "export default {}\n")

    const plugin = hubAuth(options)
    await resolvePluginConfig(plugin, root)

    expect(resolveAuthModule(plugin, AUTH_CLIENT_ID)).toBe(RESOLVED_AUTH_CLIENT_ID)
    expect(loadAuthModule(plugin, RESOLVED_AUTH_CLIENT_ID)).toBe("const options = undefined\nexport default options\nexport const extensions = []\n")
    await expect(readGenerated(root, "types", "auth.d.ts")).resolves.not.toContain("client:")
  })

  it("connects the virtual Auth Definition to ViteHub Env when available", async () => {
    const { plugin, root } = await setupAuth({ plugins: [{ name: "@vite-hub/env/vite" }] })

    expect(loadAuthDefinition(plugin)).toContain("setAuthRuntimeEnvResolver(useServerEnv, definition)")
    expect(loadAuthDefinition(plugin)).toContain("from \"@vite-hub/auth/runtime/server\"")
    expect(loadAuthDefinition(plugin)).toContain("from \"#vitehub/env/server\"")
    expect(loadAuthServer(plugin)).not.toContain("setAuthRuntimeEnvResolver")
    const ambientTypes = await readGenerated(root, "types", "auth.d.ts")
    expect(ambientTypes).toContain("import type { ServerEnv } from \"#vitehub/env/server\"")
    expect(ambientTypes).toContain("interface AuthRuntimeEnv extends ServerEnv")
  })

  it("checks access.pages in the virtual Auth Definition that the ViteHub Nuxt integration loads", async () => {
    const { plugin } = await setupAuth({ body: ["  access: { pages: { '/dashboard/**': 'user' } },"] })

    expect(loadAuthDefinition(plugin)).toContain("import { checkBuiltAuthPages } from \"@vite-hub/auth/runtime/server\"")
    expect(loadAuthDefinition(plugin)).toContain("checkBuiltAuthPages(definition, {\"/dashboard/**\":\"user\"})")
  })

  it("declares #vitehub/auth/server for a tsconfig that cannot resolve it", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    await writeFiles(root, {
      "node_modules/@vite-hub/auth/package.json": JSON.stringify({ name: "@vite-hub/auth", exports: { ".": { types: "./index.d.ts" }, "./internal/server": { types: "./internal/server.d.ts" }, "./server": { types: "./server.d.ts" } } }),
      "node_modules/@vite-hub/auth/index.d.ts": "export declare function defineAuth<T>(options: T): T\n",
      "node_modules/@vite-hub/auth/server.d.ts": "declare const authRoute: { fetch(request: Request): Promise<Response> }\nexport default authRoute\nexport declare function useAuth(event?: Request): \"ok\"\n",
      "node_modules/@vite-hub/auth/internal/server.d.ts": "export declare function createAuthAccessHandler(): void\nexport declare function getAuth(): \"ok\"\n",
      ".vitehub/env/server.d.ts": "export interface ServerEnv {}\n",
    })

    await resolvePluginConfig(hubAuth(), root, [{ name: "@vite-hub/env/vite" }])
    await writeFiles(root, {
      ".vitehub/types.d.ts": '/// <reference path="./types/auth.d.ts" />\n/// <reference path="./types/auth-server.d.ts" />\n\nexport {}\n',
      "probe.ts": 'import { createAuthAccessHandler, useAuth } from "#vitehub/auth/server"\n// @ts-expect-error getAuth is private\nimport { getAuth } from "#vitehub/auth/server"\ncreateAuthAccessHandler()\nexport const value: "ok" = useAuth()\n',
    })

    const program = ts.createProgram([join(root, ".vitehub/types.d.ts"), join(root, ".vitehub/auth/route.ts"), join(root, "probe.ts")], {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
    })
    const diagnostics = ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
    expect(diagnostics).toEqual([])
  })

  it("declares the private Auth export by path for the vite-hub distribution", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    await writeFiles(root, {
      "node_modules/vite-hub/package.json": JSON.stringify({ name: "vite-hub", exports: { "./auth/server": { types: "./auth/server.d.ts" } } }),
      "node_modules/vite-hub/auth/server.d.ts": "declare const authRoute: { fetch(request: Request): Promise<Response> }\nexport default authRoute\nexport declare function withAnonymousAuthorization(): \"anonymous\"\n",
      ".vitehub/env/server.d.ts": "export interface ServerEnv {}\n",
    })

    await resolvePluginConfig(hubAuth(undefined, { importBase: "vite-hub/auth" }), root, [{ name: "@vite-hub/env/vite" }])
    const declaration = join(root, ".vitehub/types/auth-server.d.ts")
    const probe = await writeProjectFile(root, "probe.ts", [
      'import { createAuthAccessHandler, findVerifiedAuthUserId, withAnonymousAuthorization } from "#vitehub/auth/server"',
      'export const anonymous: "anonymous" = withAnonymousAuthorization()',
      "export const access: ReturnType<typeof createAuthAccessHandler> = createAuthAccessHandler([])",
      'export const owner: Promise<string | undefined> = findVerifiedAuthUserId("ana@example.com", new Request("https://example.com"))',
      "// @ts-expect-error the real handler type, not `any`",
      "export const wrong: number = createAuthAccessHandler",
      "",
    ].join("\n"))

    const program = ts.createProgram([declaration, probe], {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
      types: [],
    })
    const diagnostics = [declaration, probe].flatMap(file => ts.getPreEmitDiagnostics(program, program.getSourceFile(file)))
      .map(diagnostic => `${diagnostic.file?.fileName}: TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`)
    expect(diagnostics).toEqual([])
  })

  it("disables the auth plugin with false", async () => {
    const root = await createTempProject()
    await writeAuth(root)

    const plugin = hubAuth(false)
    await (plugin.configResolved as (config: { root: string }) => Promise<void>)({ root })

    expect(plugin.api.getConfig()).toBeUndefined()
    expect(loadAuthDefinition(plugin)).toBe("export const definition = undefined\nexport const getAuthApp = () => undefined\nexport default definition\n")
  })

  it("keeps configured entries single after Vite resolves the Auth config", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    const middleware = { handler: "/app/middleware.ts", middleware: true, route: "/**" }

    const inlineConfig = {
      configFile: false as const,
      logLevel: "silent" as const,
      nitro: {
        cloudflare: { wrangler: { secrets: { required: ["VITEHUB_TOKEN"] } } },
        handlers: [middleware],
        plugins: ["/app/plugin.ts"],
      },
      plugins: [hubAuth()],
      root,
      server: { watch: { ignored: ["**/dist/**"] } },
      ssr: { noExternal: ["existing"] },
    }

    const resolved = await resolveConfig(inlineConfig, "build")
    const nitro = (resolved as typeof resolved & { nitro: { cloudflare: { wrangler: { secrets: { required: string[] } } }, handlers: unknown[], plugins: string[] } }).nitro

    expect(nitro.cloudflare.wrangler.secrets.required).toEqual(["VITEHUB_TOKEN"])
    expect(nitro.plugins).toEqual([clientRequestPlugin, "/app/plugin.ts"])
    expect(createAuthNitroConfig(hubAuth(), { nitro: inlineConfig.nitro, projectRoot: root })).toEqual(nitro)
    expect(nitro.handlers).toEqual([middleware, { handler: resolve(root, ".vitehub/auth/route.ts"), lazy: true, route: "/api/auth/**" }])
    expect(resolved.server.watch?.ignored).toEqual(["**/dist/**", "**/.vitehub/**"])
    expect(resolved.ssr.noExternal).toEqual(["existing", "@vite-hub/auth"])
    expect(resolved.environments.ssr?.resolve.noExternal).toEqual(["existing", "@vite-hub/auth"])
  })

  it("composes the Nuxt Nitro helper without duplicating existing arrays or mutating its input", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    const middleware = { handler: "/app/middleware.ts", middleware: true, route: "/**" }
    const nitro = { handlers: [middleware], plugins: ["/app/plugin.ts"] }
    const composed = createAuthNitroConfig(hubAuth(), { nitro, projectRoot: root })
    expect(composed).toMatchObject({ handlers: [middleware, { handler: resolve(root, ".vitehub/auth/route.ts"), route: "/api/auth/**" }], plugins: [clientRequestPlugin, "/app/plugin.ts"] })
    expect(nitro).toEqual({ handlers: [middleware], plugins: ["/app/plugin.ts"] })
    const repeated = createAuthNitroConfig(hubAuth(), { nitro: composed, projectRoot: root })
    expect(repeated).toEqual(composed)
  })


  it("registers the discovered Auth route with Nitro", async () => {
    const root = await createTempProject()
    await writeAuth(root)

    expect(mergedPluginConfig(hubAuth(), { root })).toMatchObject({
      nitro: { handlers: [{ handler: resolve(root, ".vitehub/auth/route.ts"), route: "/api/auth/**" }] },
    })
  })

  it("registers configured access routes as Nitro middleware", async () => {
    const root = await createTempProject()
    await writeAuth(root, "server/auth.ts", [
      "  appName: 'ViteHub',",
      "  access: {",
      "    routes: [",
      "      '/app',",
      "      '/app/**',",
      "      { authorize: ({ user }) => user.isAdmin === true, method: 'POST', route: '/api/app' },",
      "    ],",
      "  },",
    ])
    const plugin = hubAuth()

    expect(mergedPluginConfig(plugin, { root })).toMatchObject({
      nitro: {
        handlers: [
          { handler: resolve(root, ".vitehub/auth/route.ts"), lazy: true, route: "/api/auth/**" },
          { handler: resolve(root, ".vitehub/auth/access-middleware.ts"), middleware: true, route: "/**" },
        ],
      },
    })

    await resolvePluginConfig(plugin, root)
    expect(await readGenerated(root, "auth", "access-middleware.ts")).toContain('export default createLazyAuthAccessHandler([{"route":"/app"},{"route":"/app/**"},{"route":"/api/app","authorize":true,"method":"POST"}], () => import("#vitehub/auth/server"), ["/api/auth/**"])')
  })

  it("passes public routes and the Auth route to the generated access middleware", async () => {
    const { root } = await setupAuth({ body: ["  basePath: '/auth',", "  access: { routes: ['/**'], public: ['/'] },"] })
    expect(await readGenerated(root, "auth", "access-middleware.ts")).toContain('export default createLazyAuthAccessHandler([{"route":"/**"}], () => import("#vitehub/auth/server"), ["/auth/**","/"])')
  })

  it("uses custom Auth base paths for generated Nitro routes", async () => {
    const root = await createTempProject()
    await writeAuth(root, "server/auth.ts", ["  appName: 'ViteHub',", "  basePath: '/auth',"])

    expect(mergedPluginConfig(hubAuth(), { root })).toMatchObject({
      nitro: { handlers: [{ handler: resolve(root, ".vitehub/auth/route.ts"), lazy: true, route: "/auth/**" }] },
    })
  })

  it("keeps route opt-out for hosts that mount Auth themselves", async () => {
    const root = await createTempProject()
    await writeAuth(root, "server/auth.ts", ["  appName: 'ViteHub',", "  route: false,"])
    expect((hubAuth().config as (config: { root: string }) => { nitro?: unknown })({ root }).nitro).toBeUndefined()
  })

  it("writes the generated Nitro Auth route handler", async () => {
    const { root } = await setupAuth()

    await expect(readGenerated(root, "auth", "route.ts")).resolves.toContain("export { default } from \"#vitehub/auth/server\"")
    expect(await readGenerated(root, "auth", "access-middleware.ts")).toBe([
      'import { createLazyAuthAccessHandler } from "@vite-hub/auth/runtime/server"',
      "",
      'export default createLazyAuthAccessHandler([], () => import("#vitehub/auth/server"))',
      "",
    ].join("\n"))
  })

  it("invalidates the virtual definition module during auth definition hot updates", async () => {
    const { definition, plugin, root } = await setupAuth()
    const invalidated: string[] = []

    const handleHotUpdate = plugin.handleHotUpdate as unknown as (context: {
      file: string
      server: {
        config: { root: string }
        moduleGraph: {
          getModuleById: (id: string) => { id: string } | undefined
          invalidateModule: (module: { id: string }) => void
        }
      }
    }) => Promise<void>

    await handleHotUpdate({
      file: definition,
      server: {
        config: { root },
        moduleGraph: {
          getModuleById(id) {
            if (id === `\0${AUTH_DEFINITION_ID}`) return { id }
          },
          invalidateModule(module) {
            invalidated.push(module.id)
          },
        },
      },
    })

    expect(invalidated).toEqual([`\0${AUTH_DEFINITION_ID}`])
  })
})

describe("Auth tables in the app Database", () => {
  async function writeAuthDatabase(root: string, call: string) {
    await writeProjectFile(root, "server/auth.ts", [
      "import { defineAuth } from 'vite-hub/auth'",
      "import { authDatabase } from 'vite-hub/auth/database'",
      `export default defineAuth({ database: ${call}, emailAndPassword: { enabled: true } })`,
      "",
    ].join("\n"))
  }

  async function setupAuthDatabase(call = "authDatabase()") {
    const root = await createTempProject()
    await writeAuthDatabase(root, call)
    return root
  }

  async function contributions(root: string, plugins: Parameters<typeof collectDatabaseContributions>[0] = [hubAuth(undefined, { importBase: "vite-hub/auth" })]) {
    return await collectDatabaseContributions(plugins, { projectRoot: root, root, rootDir: root })
  }

  it("fails the config of an app that sets database: false with authDatabase()", async () => {
    const root = await setupAuthDatabase()
    expect(usesAuthDatabase({ projectRoot: root })).toBe(true)
    const plugin = hubAuth(undefined, { databaseDisabled: true, importBase: "vite-hub/auth" })
    await expect(resolveConfig({ configFile: false, plugins: [plugin], root }, "build")).rejects.toMatchObject({
      code: "AUTH_DATABASE_DISABLED",
      message: expect.stringContaining("server/auth.ts keeps users in the app Database with `authDatabase()`, but `vitehub()` sets `database: false`."),
    })
  })

  it("keeps the config of an app that sets database: false without authDatabase()", async () => {
    const root = await createTempProject()
    await writeAuth(root, "server/auth.ts", ["  database: 'memory',"])
    expect(usesAuthDatabase({ projectRoot: root })).toBe(false)
    await expect(resolveConfig({ configFile: false, plugins: [hubAuth(undefined, { databaseDisabled: true })], root }, "build")).resolves.toBeDefined()
  })

  it("adds the Better Auth tables to the implicit default Database", async () => {
    const root = await setupAuthDatabase()
    const { tables } = await contributions(root)
    expect(tables).toMatchObject([{
      database: "default",
      definition: { export: "authSqliteSchema", module: join(root, ".vitehub", "auth", "schema.ts") },
      dialect: "sqlite",
      name: "auth",
      plugin: "@vite-hub/auth/vite",
      relations: "authSqliteRelations",
    }])
    expect(discoverDatabaseDefinitions(root, { contributions: { tables } }).map(definition => definition.name)).toEqual(["default"])
  })

  it("adds Better Auth tables to the default Supabase Database", async () => {
    const root = await createTempProject()
    await writeAuthDatabase(root, "authDatabase()")
    const { collectDatabaseContributions } = await import("@vite-hub/database/vite")
    const database = { dialect: "postgresql", driver: "supabase" } as const
    const { tables } = await collectDatabaseContributions([hubAuth()], { database, projectRoot: root, root, rootDir: root })
    expect(tables).toMatchObject([{ database: "default", definition: { export: "authPostgresSchema" }, dialect: "postgresql", relations: "authPostgresRelations" }])
  })

  it("uses the Postgres tables for a Postgres Database", async () => {
    const root = await setupAuthDatabase("authDatabase('accounts')")
    await writeProjectFile(root, "server/databases/accounts/index.ts", "import { defineDatabase } from '@vite-hub/database'\nexport default defineDatabase({ name: 'accounts', dialect: 'postgresql', schema: {} })\n")
    expect((await contributions(root)).tables).toMatchObject([{ database: "accounts", definition: { export: "authPostgresSchema" }, dialect: "postgresql", relations: "authPostgresRelations" }])
  })

  it("uses the dialect of a sibling plugin's Database Definition", async () => {
    const root = await setupAuthDatabase("authDatabase('accounts')")
    const definition = await writeProjectFile(root, "accounts.ts", "export default defineDatabase({ name: 'accounts', dialect: 'postgresql', schema: {} })\n")
    const collected = await contributions(root, [
      hubAuth(),
      { name: "accounts-owner", vitehub: { databases: [{ name: "accounts", definition }] } },
    ])
    expect(collected.tables).toMatchObject([{ database: "accounts", dialect: "postgresql", definition: { export: "authPostgresSchema" } }])
    expect(discoverDatabaseDefinitions(root, { contributions: collected }).map(entry => entry.name)).toEqual(["accounts"])
    expect(() => resolveDBViteConfig(undefined, root, { contributions: collected })).not.toThrow()
  })

  it("uses the dialect contributed for the implicit default Database", async () => {
    const root = await setupAuthDatabase()
    const collected = await contributions(root, [
      hubAuth(),
      { name: "postgres-owner", vitehub: { databases: [{ name: "postgres-data", dialect: "postgresql" }] } },
    ])
    expect(collected.tables).toMatchObject([{ database: "default", dialect: "postgresql", definition: { export: "authPostgresSchema" } }])
    expect(() => resolveDBViteConfig(undefined, root, { contributions: collected })).not.toThrow()
  })

  it("names the join relations of additional fields as Better Auth's adapter reads them", async () => {
    const root = await setupAuthDatabase("authDatabase(), user: { additionalFields: { currentSessionId: { type: 'string', unique: true, references: { model: 'session', field: 'id' } } } }, session: { additionalFields: { approverId: { type: 'string', unique: true, references: { model: 'user', field: 'id' } } } }, verification: { additionalFields: { 'reviewer-id': { type: 'string', references: { model: 'user', field: 'id' } } } }")
    const { tables } = await contributions(root)
    const source = await readFile(tables[0]!.definition.module, "utf8")
    expect(source).toContain("    user: r.one.user({ from: r.session.id, to: r.user.currentSessionId }),")
    expect(source).not.toContain("    user: r.one.user({ from: r.session.userId, to: r.user.id }),")
    expect(source).toContain("    user: r.one.user({ from: r.verification[\"reviewer-id\"], to: r.user.id }),")
    expect(source).not.toContain("to: r.session.userId")
    expect(source).not.toContain("to: r.session.approverId")
  })

  it.each(["sqlite", "postgresql"] as const)("composes project plugin fields in either order on %s", async (dialect) => {
    const root = await createTempProject()
    const plugins = [
      "{ id: 'tax', schema: { organization: { fields: { taxId: { type: 'string', unique: true } } } } }",
      "{ id: 'region', schema: { organization: { fields: { region: { type: 'string', required: false } } } } }",
    ]
    const generate = async () => {
      await writeAuthDatabase(root, `authDatabase(), plugins: [${plugins.join(", ")}]`)
      const [contribution] = await hubAuth().vitehub.databases({ database: { dialect }, root, rootDir: root, projectRoot: root })
      expect(contribution?.dialect).toBe(dialect)
      return await readFile(contribution!.definition.module, "utf8")
    }
    const source = await generate()
    expect(source).toContain('"organization":{"region":{"type":"string"},"taxId":{"type":"string","required":true,"unique":true}}')
    plugins.reverse()
    expect(await generate()).toBe(source)
  })

  it("checks manual plugin columns when Database generates its schema", async () => {
    const root = await setupAuthDatabase("authDatabase(), plugins: [{ id: 'billing', schema: { invoice: { fields: { ownerId: { type: 'string', references: { model: 'user', field: 'id', onDelete: 'restrict' } }, total: Object.assign({ type: 'number' }) } } } }]")
    await symlink(resolve("node_modules"), join(root, "node_modules"), "dir")
    const generate = async (columns: string) => {
      await writeProjectFile(root, "server/databases/default.ts", [
        "import { defineDatabase } from '@vite-hub/database'",
        "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'",
        `const invoice = sqliteTable('invoices', { ${columns} })`,
        "export default defineDatabase({ schema: { invoice } })",
      ].join("\n"))
      await resolveConfig({ configFile: false, plugins: [hubDatabase(), hubAuth()], root }, "build")
    }
    await generate("id: text('id').primaryKey(), ownerId: text('owner_id'), total: integer('invoice_total')")
    await expect(generate("id: text('id').primaryKey(), ownerId: text('owner_id')")).rejects.toMatchObject({
      code: "AUTH_PLUGIN_FIELD_NOT_IN_SCHEMA",
      why: expect.stringMatching(/"billing" in server\/auth\.ts.*invoice.total/),
    })
    await writeAuthDatabase(root, "authDatabase(), plugins: [{ id: 'billing', schema: { invoice: { fields: {} } } }]")
    await expect(generate("total: integer('invoice_total')")).rejects.toMatchObject({
      code: "AUTH_PLUGIN_FIELD_NOT_IN_SCHEMA",
      why: expect.stringContaining("invoice.id"),
    })
  })

  it("adds the tables and columns of the Definition's plugins and additional fields", async () => {
    const root = await createTempProject()
    await writeProjectFile(root, "server/auth.ts", [
      "import { apiKey } from '@better-auth/api-key'",
      "import { stripe } from '@better-auth/stripe'",
      "import { twoFactor } from 'better-auth/plugins'",
      "import { defineAuth } from 'vite-hub/auth'",
      "import { authDatabase } from 'vite-hub/auth/database'",
      "import { CURRENCIES } from '../shared/money'",
      "export default defineAuth(({ env }) => ({",
      "  database: authDatabase(),",
      "  user: { additionalFields: { login: { type: 'string', required: false }, displayCurrency: { type: [...CURRENCIES], required: false, input: true } } },",
      "  plugins: [twoFactor(), apiKey(), stripe({ stripeClient: env.stripe, stripeWebhookSecret: '', subscription: { enabled: true, plans: [] } })],",
      "}))",
      "",
    ].join("\n"))
    const { tables } = await contributions(root)
    const module = join(root, ".vitehub", "auth", "schema.ts")
    expect(tables).toMatchObject([{ database: "default", definition: { export: "authSqliteSchema", module } }])
    expect(tables[0]!.tables).toMatchObject({ apikey: "apikey", subscription: "subscription", twoFactor: "two_factor", user: "user" })
    const source = await readFile(module, "utf8")
    expect(source).not.toContain("vite-hub/auth/schema\"")
    expect(source).toMatch(/^export \* from ".+\/schema-sqlite\.[jt]s"$/m)
    expect(source).not.toContain("schema-postgres")
    expect(source).not.toContain("authPostgresSchema")
    expect(source).not.toContain("authPostgresRelations")
    const sqlitePublicSource = await readGenerated(root, "auth", "public-schema.ts")
    expect(sqlitePublicSource).toContain('export * from "./schema.ts"')
    expect(sqlitePublicSource).toContain("export { createAuthPostgresSchema }")
    expect(sqlitePublicSource).toContain("AuthPostgresSchemaFor, AuthPostgresTable, AuthPostgresTableOf } from")
    expect(sqlitePublicSource).toContain("export const authPostgresSchema = /* @__PURE__ */ createAuthPostgresSchema(")
    expect(source).toContain("\"plugins\":[\"apiKey\",\"stripe\",\"twoFactor\"]")
    expect(source).toContain("\"login\":{\"type\":\"string\"}")
    expect(source).toContain("export const authSqliteRelations = defineRelationsPart(authSqliteSchema, r => ({")
    expect(source).toContain("    sessions: r.many.session({ from: r.user.id, to: r.session.userId }),")
    expect(source).toContain("    user: r.one.user({ from: r.twoFactor.userId, to: r.user.id }),")
    expect(source).toContain("    oauthClients: r.many.oauthClient({ from: r.oauthClientResource.clientId, to: r.oauthClient.clientId }),")

    const [pgContribution] = await hubAuth().vitehub.databases({ database: { dialect: "postgresql" }, projectRoot: root, root, rootDir: root })
    expect(pgContribution).toMatchObject({ database: "default", definition: { export: "authPostgresSchema", module }, dialect: "postgresql", relations: "authPostgresRelations" })
    const pgSource = await readFile(module, "utf8")
    expect(pgSource).toMatch(/^export \* from ".+\/schema-postgres\.[jt]s"$/m)
    expect(pgSource).toContain("export const authPostgresSchema = createAuthPostgresSchema(")
    expect(pgSource).toContain("export const authPostgresRelations = defineRelationsPart(authPostgresSchema, r => ({")
    expect(pgSource).not.toContain("schema-sqlite")
    expect(pgSource).not.toContain("authSqliteSchema")
    expect(pgSource).not.toContain("authSqliteRelations")
    const publicSource = await readGenerated(root, "auth", "public-schema.ts")
    expect(publicSource).toContain('export * from "./schema.ts"')
    expect(publicSource).toContain("export { createAuthSqliteSchema }")
    expect(publicSource).toContain("AuthSqliteSchemaFor, AuthSqliteTable, AuthSqliteTableOf } from")
    expect(publicSource).toContain("export const authSqliteSchema = /* @__PURE__ */ createAuthSqliteSchema(")

    await writeAuthDatabase(root, "authDatabase()")
    expect((await contributions(root)).tables).toMatchObject([{ definition: { module } }])
    expect(await readFile(module, "utf8")).toContain("createAuthSqliteSchema({})")
  })

  it("resolves the Auth schema specifiers to the tables that Auth adds", async () => {
    const root = await setupAuthDatabase()
    const module = join(root, ".vitehub", "auth", "public-schema.ts")
    const resolved = await resolveConfig({ configFile: false, plugins: [hubAuth(undefined, { importBase: "vite-hub/auth" })], root }, "build")
    expect(resolved.resolve.alias).toEqual(expect.arrayContaining([
      { find: "@vite-hub/auth/schema", replacement: module },
      { find: "vite-hub/auth/schema", replacement: module },
    ]))
    expect(await readGenerated(root, "types", "auth.d.ts")).toContain("schema: typeof import(\"../auth/public-schema.js\")")

    const other = await createTempProject()
    await writeFile(join(other, "server.auth.ts"), "import { defineAuth } from 'vite-hub/auth'\nexport default defineAuth({ emailAndPassword: { enabled: true } })\n")
    const plain = await resolveConfig({ configFile: false, plugins: [hubAuth(undefined, { importBase: "vite-hub/auth" })], root: other }, "build")
    expect(plain.resolve.alias.map(entry => entry.find)).not.toContain("vite-hub/auth/schema")
  })

  it("adds tables from used helper exports in the files that Vite selects", async () => {
    const root = await createTempProject()
    await writeFiles(root, {
      "src/server/auth-plugins.js": [
        "import { stripe } from '@better-auth/stripe'",
        "export function authPlugins(stripeClient) {",
        "  return [stripe({ stripeClient, stripeWebhookSecret: '', subscription: { enabled: true, plans: [] } })]",
        "}",
        "",
      ].join("\n"),
      "src/server/auth-plugins.ts": [
        "import { username } from 'better-auth/plugins'",
        "export const authPlugins = () => [username()]",
      ].join("\n"),
      "server/plugins/index.mjs": "export { accountProtection, loginByUsername } from './protection.js'",
      "server/plugins/protection.tsx": [
        "import { twoFactor, username } from 'better-auth/plugins'",
        "export const accountProtection = () => [twoFactor()]",
        "export const loginByUsername = () => [username()]",
      ].join("\n"),
      "server/auth.ts": [
        "import { defineAuth } from 'vite-hub/auth'",
        "import { authDatabase } from 'vite-hub/auth/database'",
        "import { authPlugins } from '../src/server/auth-plugins'",
        "import { accountProtection, loginByUsername } from './plugins'",
        "export default defineAuth(({ env }) => ({",
        "  database: authDatabase(),",
        "  plugins: [...authPlugins(env.stripe), ...accountProtection()],",
        "  user: { additionalFields: { username: { type: 'string', required: true } } },",
        "}))",
        "",
      ].join("\n"),
    })
    const { tables } = await contributions(root)
    expect(tables[0]!.tables).toMatchObject({ subscription: "subscription", twoFactor: "two_factor", user: "user" })
    const source = await readGenerated(root, "auth", "schema.ts")
    expect(source).toContain("\"plugins\":[\"stripe\",\"twoFactor\"]")
    expect(source).toContain("\"username\":{\"type\":\"string\",\"required\":true}")
  })

  it("keeps the Auth tables of the latest migration as they are", async () => {
    const root = await setupAuthDatabase()
    await writeProjectFile(root, "server/databases/default/migrations/20260101000000_hand/snapshot.json", JSON.stringify({ dialect: "sqlite", ddl: [
      { entityType: "tables", name: "organization" },
      { entityType: "columns", table: "organization", name: "created_at", notNull: true, default: "(cast(unixepoch('subsecond') * 1000 as integer))" },
      { entityType: "indexes", table: "organization", name: "organization_slug_idx", columns: [{ value: "slug", isExpression: false }], isUnique: true },
      { entityType: "tables", name: "notes" },
    ] }))
    const { tables } = await contributions(root)
    const module = join(root, ".vitehub", "auth", "schema.ts")
    expect(tables).toMatchObject([{ definition: { export: "authSqliteSchema", module } }])
    const source = await readFile(module, "utf8")
    expect(source).toContain("createAuthSqliteSchema({}, {\"organization\":{\"columns\":{\"created_at\":{\"notNull\":true,\"default\":")
    expect(source).toContain("\"name\":\"organization_slug_idx\"")
    expect(source).not.toContain('"notes":')
    expect(source).toContain(', ["notes","organization","organization_slug_idx"])')
  })

  it("adds no tables without authDatabase()", async () => {
    const root = await createTempProject()
    await writeAuth(root)
    expect((await contributions(root)).tables).toEqual([])
    expect((await contributions(root, [hubAuth(false)])).tables).toEqual([])
  })
})
