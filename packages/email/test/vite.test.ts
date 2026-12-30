import { mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { join, posix } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { env } from "@vite-hub/env"
import * as rolldown from "@vite-hub/internal/build/rolldown"
import { VITEHUB_GENERATED_ROOT, VITEHUB_PROJECT_ROOT } from "@vite-hub/internal/build/vite"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { build } from "vite"

import { createEmail } from "../src/client.ts"
import { renderEmailMarkdown } from "../src/markdown.ts"
import { EMAIL_DEFINITION_ID, hubEmail, hubEmailOptionalPeerResolver, resolveEmailTemplateModulePath } from "../src/vite.ts"
import { startFakeSmtpServer } from "./conformance/smtp-server.ts"
import { createTempProject, stubEnv, stubGlobal, writeFiles } from "./support/env.ts"
import {
  attachFakeDevServer,
  buildConfigHook,
  functionHook,
  loadConfiguredDefinition,
  loadDefinition,
  openViteServer,
  resolveDefinition,
  resolvePlugin,
} from "./support/vite.ts"

const emailProject = (files?: Record<string, string>) => createTempProject("vitehub-email-vite-", files)
const readText = (root: string, ...parts: string[]) => readFile(join(root, ...parts), "utf8")
const hostedEmail = (options: Parameters<typeof hubEmail>[0] & { databaseImport?: string, hosting?: string }) => hubEmail(options)
const resendApiKeyPlugin = (extra: Partial<Parameters<typeof hubEmail>[0]> = {}) =>
  hubEmail({ driver: "resend", options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) }, ...extra })
const openEmailServer = (root: string, plugins: unknown[], extra: Record<string, unknown> = {}) =>
  openViteServer({ appType: "custom", configFile: false, plugins, root, server: { middlewareMode: true }, ...extra } as never)
const importBuiltDefinition = <T = { default: Parameters<typeof createEmail>[0] & { canSend: boolean } }>(plugin: ReturnType<typeof hubEmail>) =>
  import(pathToFileURL(plugin.api.getDefinition()!.handler).href) as Promise<T>

async function setupCloudflareWrangler(nitro: Record<string, unknown> = {}) {
  const root = await emailProject()
  const serverDir = join(root, ".output", "server")
  const configFile = join(serverDir, "wrangler.json")
  await mkdir(serverDir, { recursive: true })
  const plugin = hubEmail({ driver: "cloudflare" })
  const compiled: Array<() => Promise<void>> = []
  plugin.nitro.setup({ hooks: { hook: (_name, callback) => compiled.push(callback) }, options: { output: { serverDir } } })
  await buildConfigHook(plugin)({ nitro: { preset: "cloudflare-module", ...nitro } })
  const runCompiled = async () => {
    for (const callback of compiled) await callback()
  }
  return { configFile, runCompiled }
}

describe("hubEmail", () => {
  it("builds template sends without an Email Definition import warning", async () => {
    const runtime = fileURLToPath(new URL("../dist/index.js", import.meta.url))
    const root = await emailProject({
      "server/emails/welcome.md": "---\nsubject: Welcome\n---\n\nHello!\n",
      "server.mjs": `export { email } from ${JSON.stringify(runtime)}\n`,
    })
    const entry = join(root, "server.mjs")
    const warnings: string[] = []

    await build({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [hubEmail({ driver: "log" })],
      build: {
        ssr: entry,
        write: false,
        rolldownOptions: {
          onLog(level, log, handleLog) {
            if (log.code === "INEFFECTIVE_DYNAMIC_IMPORT" && log.message.includes(EMAIL_DEFINITION_ID)) {
              warnings.push(log.message)
            }
            handleLog(level, log)
          },
        },
      },
    })

    expect(warnings).toEqual([])
  })

  it("removes stale Email declarations when the integration is disabled", async () => {
    const root = await emailProject({ ".vitehub/types/email.d.ts": "stale declarations\n" })

    await hubEmailOptionalPeerResolver().api.prepareTypes(root)

    await expect(readText(root, ".vitehub", "types", "email.d.ts")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("preserves declarations owned by a separately installed Email plugin", async () => {
    const root = await emailProject({ ".vitehub/types/email.d.ts": "owned declarations\n" })
    const resolver = hubEmailOptionalPeerResolver()

    await functionHook(resolver.configResolved, "configResolved")({
      plugins: [{ name: "@vite-hub/email/vite" }, resolver],
      root,
    })

    await expect(readText(root, ".vitehub", "types", "email.d.ts")).resolves.toBe("owned declarations\n")
  })

  it("filters the resolveId and load hooks to the ids that Email handles", () => {
    const plugin = hubEmail({ driver: "resend" })
    const idFilter = (hook: unknown): RegExp => {
      const id: unknown = Reflect.get(Object(Reflect.get(Object(hook), "filter")), "id")
      if (!(id instanceof RegExp)) throw new TypeError("Expected an id filter")
      return id
    }
    const matches = (pattern: RegExp, ids: string[]) => ids.filter(id => pattern.test(id))
    expect(matches(idFilter(plugin.resolveId), [
      "#vitehub/email/definition",
      "#vitehub/emails/welcome",
      "#vitehub/emails/../secret",
      "#vitehub/email/definition.mjs",
      "#vitehub/email",
      "#vitehub/emails",
      "@vite-hub/email",
      "/app/server/emails/welcome.md",
    ])).toEqual(["#vitehub/email/definition", "#vitehub/emails/welcome", "#vitehub/emails/../secret"])
    expect(matches(idFilter(plugin.load), [
      "\0#vitehub/email/definition",
      "/@fs/app/server/emails/welcome.md?email-template",
      "#vitehub/email/definition",
      "\0#vitehub/email/definition.mjs",
      "/app/server/emails/welcome.md",
      "/app/server/emails/welcome.md?email-template&raw",
    ])).toEqual(["\0#vitehub/email/definition", "/@fs/app/server/emails/welcome.md?email-template"])
  })

  it("owns generated template module paths", () => {
    expect(resolveEmailTemplateModulePath("/tmp/templates", "#vitehub/emails/monthly/detail"))
      .toBe("/tmp/templates/monthly~2Fdetail.mjs")
    expect(resolveEmailTemplateModulePath("/tmp/templates", "other/module")).toBeUndefined()
    expect(() => resolveEmailTemplateModulePath("/tmp/templates", "#vitehub/emails/../secret"))
      .toThrow("is not valid")
  })

  it("generates a server-only Email definition without resolving credentials at config time", async () => {
    const root = await emailProject()
    const secret = "re_build-secret-sentinel"
    stubEnv("RESEND_API_KEY", secret)
    const plugin = resendApiKeyPlugin()

    await resolvePlugin(plugin, root)

    const definition = plugin.api.getDefinition()
    expect(definition).toMatchObject({ driver: "resend", name: "default" })
    expect(resolveDefinition(plugin)).toBe(`\0${EMAIL_DEFINITION_ID}`)
    expect(loadDefinition(plugin)).toContain(JSON.stringify(definition?.handler))
    const source = await loadConfiguredDefinition(plugin)
    expect(source).toContain("https://api.resend.com")
    expect(source).toContain("RESEND_API_KEY")
    expect(source).toMatch(/options(?:\.apiKey|\[["'`]apiKey["'`]\])\?\.unseal\(\)/)
    expect(source).not.toContain(secret)
  })

  it("preserves prototype-named options in the executable Email definition", async () => {
    const root = await emailProject({ "capture-driver.mjs": "export default options => options\n" })
    const driver = join(root, "capture-driver.mjs")
    stubEnv("EMAIL_PROTOTYPE_SECRET", "prototype-secret")
    const plugin = hubEmail({
      driver: "resend",
      options: {
        ["__proto__"]: env({ secret: true, source: env.source("EMAIL_PROTOTYPE_SECRET") }),
        constructor: "own constructor",
        toString: "own toString",
        nested: {
          ["__proto__"]: { marker: "nested prototype" },
          constructor: "nested constructor",
          toString: "nested toString",
        },
      },
    })
    const bundle = rolldown.bundleEsmEntry
    const bundler = vi.spyOn(rolldown, "bundleEsmEntry").mockImplementationOnce((entry, output, options) =>
      bundle(entry, output, {
        ...options,
        alias: { [fileURLToPath(new URL("../src/drivers/resend.ts", import.meta.url))]: driver },
      }),
    )
    onTestFinished(() => bundler.mockRestore())
    await resolvePlugin(plugin, root)

    const module = await importBuiltDefinition<{
      default: { driver: () => Record<string, unknown> & { nested: Record<string, unknown> } }
    }>(plugin)
    const options = module.default.driver()
    expect(Object.hasOwn(options, "__proto__")).toBe(true)
    expect(options["__proto__"]).toBe("prototype-secret")
    expect(options.constructor).toBe("own constructor")
    expect(options.toString).toBe("own toString")
    expect(Object.getPrototypeOf(options)).toBe(Object.prototype)
    expect(Object.hasOwn(options.nested, "__proto__")).toBe(true)
    expect(options.nested["__proto__"]).toEqual({ marker: "nested prototype" })
    expect(options.nested.constructor).toBe("nested constructor")
    expect(options.nested.toString).toBe("nested toString")
    expect(Object.getPrototypeOf(options.nested)).toBe(Object.prototype)
    expect(await loadConfiguredDefinition(plugin)).not.toContain("prototype-secret")
  })

  it("reads Cloudflare Email credentials from the current runtime binding", async () => {
    const root = await emailProject()
    const plugin = resendApiKeyPlugin()
    const config = buildConfigHook(plugin)

    const cloudflareConfig = { nitro: {
      cloudflare: { wrangler: { compatibility_flags: ["custom"] } },
      preset: "cloudflare-module",
    } }
    expect(await config(cloudflareConfig)).not.toHaveProperty("nitro")
    expect(cloudflareConfig).toMatchObject({
      nitro: {
        cloudflare: { nodeCompat: true, wrangler: { compatibility_flags: ["custom"] } },
        rollupConfig: { external: ["cloudflare:workers"] },
      },
    })
    await resolvePlugin(plugin, root)

    const source = await loadConfiguredDefinition(plugin)
    expect(source).toMatch(/import\s*\{\s*env\s*\}\s*from\s*"cloudflare:workers"/)
    expect(source).toContain("runWithCloudflareEnv(env,()=>resolveServerEnv(registry))")
  })

  it("passes withIdempotency of the Database to the Email definition", async () => {
    const root = await emailProject({ "database.mjs": "export const withIdempotency = async () => []\n" })
    const plugin = hostedEmail({ driver: "log", databaseImport: join(root, "database.mjs") })
    await resolvePlugin(plugin, root)

    const source = await loadConfiguredDefinition(plugin)
    expect(source).toContain("get idempotency()")
    expect(source).toContain("withIdempotency")
  })

  it("wires the Cloudflare Email driver to its Worker binding", async () => {
    const root = await emailProject()
    const plugin = hubEmail({ driver: "cloudflare" })
    const config = buildConfigHook(plugin)
    const cloudflareConfig = { nitro: { preset: "cloudflare-module" } }

    await config(cloudflareConfig)
    expect(cloudflareConfig).toMatchObject({
      nitro: {
        cloudflare: { wrangler: { send_email: [{ name: "EMAIL" }] } },
        rollupConfig: { external: ["cloudflare:workers", "cloudflare:email"] },
      },
    })
    expect((cloudflareConfig.nitro as Record<string, unknown>).modules).toEqual([plugin.nitro])

    await resolvePlugin(plugin, root)
    const source = await loadConfiguredDefinition(plugin)
    expect(source).toContain("binding:env.EMAIL")
    expect(source).not.toContain("cloudflare:email")
    expect(source).not.toContain("fileURLToPath(import.meta.url)")
  })

  it("keeps one EMAIL binding when the project's Wrangler file also declares it", async () => {
    const { configFile, runCompiled } = await setupCloudflareWrangler()
    const compileBindings = async (send_email: unknown[]) => {
      await writeFile(configFile, JSON.stringify({ send_email }))
      await runCompiled()
      return JSON.parse(await readFile(configFile, "utf8")).send_email
    }

    await expect(compileBindings([{ name: "EMAIL" }, { name: "EMAIL", destination_address: "me@example.com" }, { name: "ALERTS" }])).resolves.toEqual([{ name: "EMAIL", destination_address: "me@example.com" }, { name: "ALERTS" }])
    await expect(compileBindings([{ name: "EMAIL" }, { name: "EMAIL" }])).resolves.toEqual([{ name: "EMAIL" }])
    await expect(compileBindings([{ name: "EMAIL" }])).resolves.toEqual([{ name: "EMAIL" }])
  })

  it("leaves EMAIL bindings that the project declares in Nitro config", async () => {
    const { configFile, runCompiled } = await setupCloudflareWrangler({ cloudflare: { wrangler: { send_email: [{ name: "EMAIL" }] } } })

    const source = JSON.stringify({ send_email: [{ name: "EMAIL" }, { name: "EMAIL" }] })
    await writeFile(configFile, source)
    await runCompiled()
    expect(await readFile(configFile, "utf8")).toBe(source)
  })

  it("rejects the smtp driver on Cloudflare hosts", async () => {
    const plugin = hubEmail({ driver: "smtp", options: { host: "smtp.example.com" } })
    const config = buildConfigHook(plugin)

    await expect(config({ nitro: { preset: "cloudflare-module" } })).rejects.toThrow(expect.objectContaining({
      code: "EMAIL_HOST_UNSUPPORTED",
      why: "The \"smtp\" driver opens TCP connections with nodemailer, and Cloudflare Workers cannot run it.",
    }))
  })

  it("fails the build of the smtp driver when nodemailer is not installed", async () => {
    const root = await emailProject()
    const plugin = hubEmail({ driver: "smtp", options: { host: "smtp.example.com" } })
    await buildConfigHook(plugin)({ root })

    await expect(resolvePlugin(plugin, root)).rejects.toThrow(expect.objectContaining({ code: "EMAIL_SMTP_NODEMAILER_MISSING" }))
  })

  it("leaves nodemailer for the app build to resolve", async () => {
    const root = await emailProject()
    await mkdir(join(root, "node_modules"), { recursive: true })
    await symlink(fileURLToPath(new URL("../node_modules/nodemailer", import.meta.url)), join(root, "node_modules", "nodemailer"), "dir")
    stubEnv("SMTP_HOST", undefined)
    stubEnv("VITEHUB_OPTIONS_HOST", undefined)
    const plugin = hubEmail({ driver: "smtp", options: { host: env({ optional: true, source: env.source("SMTP_HOST") }) } })
    await buildConfigHook(plugin)({ root })
    await resolvePlugin(plugin, root)

    const source = await loadConfiguredDefinition(plugin)
    expect(source).toMatch(/import\(["'`]nodemailer["'`]\)/)
    expect(source).not.toContain("etherealWeb")
    const { default: definition } = await importBuiltDefinition(plugin)
    expect(definition.canSend).toBe(false)
    stubEnv("SMTP_HOST", "smtp.example.com")
    expect(definition.canSend).toBe(true)
  })

  it("reuses one pooled smtp driver across generated client sends and recreates it when runtime options change", async () => {
    const root = await emailProject()
    await mkdir(join(root, "node_modules"), { recursive: true })
    await symlink(fileURLToPath(new URL("../node_modules/nodemailer", import.meta.url)), join(root, "node_modules", "nodemailer"), "dir")
    const firstServer = await startFakeSmtpServer()
    const secondServer = await startFakeSmtpServer()
    onTestFinished(async () => {
      await firstServer.close()
      await secondServer.close()
    })
    stubEnv("SMTP_PORT", String(firstServer.port))
    stubEnv("VITEHUB_OPTIONS_PORT", undefined)
    const plugin = hubEmail({
      driver: "smtp",
      options: {
        host: "127.0.0.1",
        port: env({ source: env.source("SMTP_PORT") }),
      },
    })
    await buildConfigHook(plugin)({ root })
    await resolvePlugin(plugin, root)

    const { default: definition } = await importBuiltDefinition(plugin)
    const client = createEmail(definition)
    const message = { from: "app@example.com", subject: "Pooled", text: "Hello", to: "ada@example.com" }

    for (let index = 0; index < 3; index++) {
      await expect(client.send(message)).resolves.toMatchObject([undefined, { driver: "smtp" }])
    }
    expect(firstServer.accepted()).toBe(3)
    expect(firstServer.connections()).toBe(1)

    stubEnv("SMTP_PORT", String(secondServer.port))
    await expect(client.send(message)).resolves.toMatchObject([undefined, { driver: "smtp" }])
    await expect(client.send(message)).resolves.toMatchObject([undefined, { driver: "smtp" }])
    expect(secondServer.accepted()).toBe(2)
    expect(secondServer.connections()).toBe(1)
  })

  it("rejects the Cloudflare Email driver on non-Cloudflare hosts", async () => {
    const plugin = hubEmail({ driver: "cloudflare" })
    const config = buildConfigHook(plugin)

    await expect(config({ nitro: { preset: "vercel" } })).rejects.toThrow("The \"cloudflare\" driver needs a Cloudflare host.")
  })

  it("loads only discovered Email template modules", async () => {
    const root = await emailProject({
      "prompt.template.md": "Other template",
      "server/emails/welcome.md": "Hello {{ data.name }}",
    })
    const unrelated = join(root, "prompt.template.md")
    const plugin = hubEmail({ driver: "resend" })
    await plugin.api.prepareTypes({ projectRoot: root })
    const load = functionHook(plugin.load, "load")

    expect(await load(`${unrelated}?email-template`)).toBeUndefined()
    expect(await load(`/@fs/${unrelated}?email-template`)).toBeUndefined()
    const id = await functionHook(plugin.resolveId, "resolveId")("#vitehub/emails/welcome")
    expect(await load(id)).toContain("Hello {{ data.name }}")
  })

  it("generates exact virtual module types for discovered Email templates", async () => {
    const root = await emailProject({
      "server/emails/_layout.md": "Layout",
      "server/emails/_partials/footer.md": "Footer",
      "server/emails/monthly-recap.md": '---\nsubject: \'Your recap for `{{ data.month }}` :insert{:markdown="data.ignored"}\'\n---\n\nHello there',
      "server/emails/monthly-recap/index.mjs/detail.md": "Nested detail",
    })
    const template = join(root, "server", "emails", "monthly-recap.md")
    const nestedTemplate = join(root, "server", "emails", "monthly-recap", "index.mjs", "detail.md")
    const plugin = hubEmail({ driver: "cloudflare" })

    await resolvePlugin(plugin, root)

    expect(await functionHook(plugin.resolveId, "resolveId")("#vitehub/emails/monthly-recap"))
      .toBe(`/@fs/${template}?email-template`)
    expect(await readFile(join(root, ".vitehub", "types", "email.d.ts"), "utf8")).toBe([
      'declare module "#vitehub/emails/monthly-recap/index.mjs/detail" {',
      "  const render: (data?: Record<string, never>) => Promise<{ html: string, text: string }>",
      "  export default render",
      "}",
      "",
      'declare module "#vitehub/emails/monthly-recap" {',
      "  const render: (data: {",
      '    "month": string | number | boolean',
      "  }) => Promise<{ subject: string, html: string, text: string }>",
      "  export default render",
      "}",
      "",
    ].join("\n"))
    expect(await readFile(join(root, ".vitehub", "types", "email-templates.d.ts"), "utf8")).toBe([
      'import "@vite-hub/email"',
      "",
      'declare module "@vite-hub/email" {',
      "  interface EmailTemplateRegistry {",
      '    "monthly-recap/index.mjs/detail": {',
      "      data: Record<string, never>",
      "      subject: false",
      "    }",
      '    "monthly-recap": {',
      "      data: {",
      '        "month": string | number | boolean',
      "      }",
      "      subject: true",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"))
    await expect(readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" })
    expect(await readFile(join(root, ".vitehub", "email", "preview.mjs"), "utf8")).toMatch(/export const renderEmailTemplate = async \(source, data, name\) => Object\.hasOwn\(vueTemplates, name\)\n.+\n  : \(await import\(".+\/markdown\.ts"\)\)\.renderEmailMarkdown\(source, \{ data \}\)/)
    await expect(plugin.api.prepareTypes({ materialize: true, projectRoot: root }))
      .resolves.toEqual({
        "monthly-recap": join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"),
        "monthly-recap/index.mjs/detail": join(root, ".vitehub", "email", "templates", "monthly-recap~2Findex.mjs~2Fdetail.mjs"),
      })
    expect(await readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .toContain("Hello there")
    expect(await readFile(join(root, ".vitehub", "email", "templates", "monthly-recap~2Findex.mjs~2Fdetail.mjs"), "utf8"))
      .toContain("Nested detail")
    await rm(template)
    await rm(nestedTemplate)
    await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
    await expect(readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" })
    expect(await readFile(join(root, ".vitehub", "types", "email.d.ts"), "utf8")).toBe("")
    await expect(readFile(join(root, ".vitehub", "types", "email-templates.d.ts"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" })
    expect(await readFile(join(root, ".vitehub", "email", "preview.mjs"), "utf8")).toContain("export const renderEmailTemplate = undefined")
    expect(() => functionHook(plugin.resolveId, "resolveId")("#vitehub/emails/../secret"))
      .toThrow("is not valid")
  })

  it("stops the build for a template written before `data.` bindings, and names the file", async () => {
    const root = await emailProject({
      "server/emails/analysis-error.md": "Strata could not complete the run for `{{ repoPath }}`.\n\n```text\n{{ errorMessage }}\n```\n\n[Open the analysis]({{ resultUrl }})\n",
    })
    const file = join(root, "server", "emails", "analysis-error.md")
    const plugin = hubEmail({ driver: "log" })

    const error = await plugin.api.prepareTypes({ projectRoot: root }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: "EMAIL_TEMPLATE_SYNTAX_INVALID", message: expect.stringContaining("server/emails/analysis-error.md") })
    expect((error as Error).cause).toMatchObject({ code: "MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA" })

    for (const source of ["`{{ repoPath }}`", "`{{ data.repoPath }}`"]) {
      await writeFile(file, source)
      await expect(plugin.api.prepareTypes({ projectRoot: root })).rejects.toMatchObject({
        code: "EMAIL_TEMPLATE_SYNTAX_INVALID",
        cause: { code: "MARKDOWN_TEMPLATE_BINDING_IN_CODE" },
      })
    }

    await writeFile(file, "Strata could not complete the run for **{{ data.repoPath }}**.\n")
    await plugin.api.prepareTypes({ projectRoot: root })
    expect(await readText(root, ".vitehub", "types", "email-templates.d.ts")).toContain("\"repoPath\": string | number | boolean")
  })

  it.each(["title: Hi", "subject: [Hi]"])("reports invalid template frontmatter: %s", async (frontmatter) => {
    const root = await emailProject({ "server/emails/welcome.md": `---\n${frontmatter}\n---\n\nHello there` })

    await expect(hubEmail({ driver: "log" }).api.prepareTypes({ projectRoot: root })).rejects.toMatchObject({
      code: "EMAIL_TEMPLATE_FRONTMATTER_INVALID",
      message: expect.stringContaining("server/emails/welcome.md"),
    })
  })

  it("materializes templates before Cloudflare builds", async () => {
    const root = await emailProject({ "server/emails/monthly-recap.md": "Hello there" })
    const plugin = hostedEmail({ driver: "cloudflare", hosting: "cloudflare-module" })
    const config = buildConfigHook(plugin)

    expect(await config({ root })).toMatchObject({ resolve: { alias: [
      { find: EMAIL_DEFINITION_ID, replacement: join(root, ".vitehub", "email", "definition.mjs") },
      {
        find: /^#vitehub\/emails\/monthly-recap$/,
        replacement: join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"),
      },
    ] } })
    await resolvePlugin(plugin, root)

    expect(await readText(root, ".vitehub", "email", "templates", "monthly-recap.mjs")).toContain("Hello there")
    const buildStart = functionHook(plugin.buildStart, "buildStart")
    const addWatchFile = vi.fn()
    await buildStart.call({ addWatchFile })
    expect(addWatchFile).toHaveBeenCalledWith(join(root, "server", "emails"))
    await writeFile(join(root, "server", "emails", "monthly-recap.md"), "Updated template")
    await buildStart.call({ addWatchFile: vi.fn() })
    expect(await readText(root, ".vitehub", "email", "templates", "monthly-recap.mjs")).toContain("Updated template")
  })

  it("renders Email templates in development and materialized output without a Markdown import plugin", async () => {
    const root = await emailProject({
      "server/emails/welcome.md": "Hello {{ data.name }}\n\n@../shared/policy.md",
      "server/shared/policy.md": "::if{ready}\nReady for review.\n::else\nPending.\n::",
    })
    const plugin = hubEmail({ driver: "resend" })
    const server = await openEmailServer(root, [plugin])
    const development = await server.ssrLoadModule("#vitehub/emails/welcome") as { default: (data: { name: string, ready: boolean }) => Promise<{ html: string, text: string }> }
    await expect(development.default({ name: "*Draft*", ready: false })).resolves.toEqual({ html: "<p>Hello *Draft*</p>\n<p>@../shared/policy.md</p>", text: "Hello \\*Draft\\*\n\n@../shared/policy.md" })
    await server.close()
    const paths = await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
    await rm(join(root, "server"), { recursive: true })
    const deployed = await import(pathToFileURL(paths.welcome!).href) as typeof development
    await expect(deployed.default({ name: "Team", ready: true })).resolves.toMatchObject({ text: "Hello Team\n\n@../shared/policy.md" })
  })

  it("materializes templates before Nuxt writes the tsconfig files that the app tsconfig.json references", async () => {
    const root = await emailProject({
      "server/emails/welcome.md": "Hello {{ data.name }}",
      "tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./.nuxt/tsconfig.app.json" }, { path: "./.nuxt/tsconfig.server.json" }] }),
    })

    const paths = await hubEmail({ driver: "resend" }).api.prepareTypes({ materialize: true, projectRoot: root })

    const template = await import(pathToFileURL(paths.welcome!).href) as { default: (data: { name: string }) => Promise<{ html: string, text: string }> }
    await expect(template.default({ name: "ViteHub" })).resolves.toEqual({ html: "<p>Hello ViteHub</p>", text: "Hello ViteHub" })
  })

  it("bundles the Email definition before Nuxt writes the tsconfig files that the app tsconfig.json references", async () => {
    const root = await emailProject({
      "tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./.nuxt/tsconfig.app.json" }, { path: "./.nuxt/tsconfig.server.json" }] }),
    })
    const plugin = hubEmail({ driver: "cloudflare" })
    await buildConfigHook(plugin)({ nitro: { preset: "cloudflare-module" } })

    await resolvePlugin(plugin, root)

    expect(await loadConfiguredDefinition(plugin)).toMatch(/from\s*"cloudflare:workers"/)
  })

  it("resolves nested standalone host templates through exact aliases", async () => {
    const root = await emailProject({ "server/emails/monthly.md": "Monthly" })
    const nestedTemplate = join(root, "server", "emails", "monthly", "detail.md")
    const server = await openEmailServer(root, [hostedEmail({ driver: "resend", hosting: "vercel" })])
    await writeFiles(root, { "server/emails/monthly/detail.md": "Nested detail" })
    expect((await server.pluginContainer.resolveId("#vitehub/emails/monthly/detail"))?.id)
      .toBe(`${posix.join("/@fs", nestedTemplate.replaceAll("\\", "/"))}?email-template`)
  })

  it("refreshes when a template is added under ..notes", async () => {
    const root = await emailProject({ "server/emails/welcome.md": "Welcome" })
    const emails = join(root, "server", "emails")
    await mkdir(join(emails, "..notes"), { recursive: true })
    const plugin = hubEmail({ driver: "resend" })
    await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
    await resolvePlugin(plugin, root)
    const { logError, send, watcher } = attachFakeDevServer(plugin)
    onTestFinished(async () => {
      await functionHook(plugin.closeBundle, "closeBundle")()
    })
    const note = join(emails, "..notes", "copy.md")
    await writeFile(note, "Launch copy")
    watcher.emit("add", note)
    await vi.waitFor(() => expect(send.mock.calls.length + logError.mock.calls.length).toBeGreaterThan(0))
    expect(logError.mock.calls).toEqual([])
    expect(send).toHaveBeenCalledWith({ type: "full-reload" })
    const output = resolveEmailTemplateModulePath(join(root, ".vitehub/email/templates"), "#vitehub/emails/..notes/copy")
    expect(await readFile(output!, "utf8")).toContain("Launch copy")
  })

  it("drains active and queued template refreshes and removes listeners on close", async () => {
    const root = await emailProject({ "server/emails/welcome.md": "Initial template" })
    const template = join(root, "server", "emails", "welcome.md")
    const plugin = hubEmail({ driver: "resend" })
    await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
    await resolvePlugin(plugin, root)
    const { logError, send, watcher } = attachFakeDevServer(plugin)
    let signalStarted!: () => void
    const started = new Promise<void>((resolve) => { signalStarted = resolve })
    let resume!: () => void
    const resumed = new Promise<void>((resolve) => { resume = resolve })
    const bundle = rolldown.bundleEsmEntry
    const bundler = vi.spyOn(rolldown, "bundleEsmEntry").mockImplementationOnce(async (...args) => {
      const result = await bundle(...args)
      signalStarted()
      await resumed
      return result
    })
    let closing: Promise<void> | undefined
    onTestFinished(async () => {
      resume()
      await closing
      bundler.mockRestore()
    })
    await writeFile(template, "Updated template")
    watcher.emit("change", template)
    await started
    await writeFile(template, "Latest template")
    watcher.emit("change", template)
    let closed = false
    closing = Promise.resolve(functionHook(plugin.closeBundle, "closeBundle")()).then(() => { closed = true })
    await Promise.resolve()
    expect(closed).toBe(false)
    for (const event of ["add", "change", "unlink"]) expect(watcher.listenerCount(event)).toBe(0)
    watcher.emit("change", template)
    resume()
    await closing
    expect(logError).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(await readText(root, ".vitehub", "email", "templates", "welcome.mjs")).toContain("Latest template")
    expect(bundler).toHaveBeenCalledTimes(2)
  })

  it("bundles the shared Markdown runtime once across materialized Markdown templates", async () => {
    const root = await emailProject({
      "server/emails/welcome.md": "---\nsubject: Welcome {{ data.name }}\n---\n\nHello **{{ data.name }}**",
      "server/emails/invoice.md": "---\nsubject: Invoice {{ data.id }}\n---\n\nAmount: {{ data.amount }}",
      "server/emails/nested/receipt.md": "Receipt for {{ data.item }}",
    })
    const bundler = vi.spyOn(rolldown, "bundleEsmEntry")
    onTestFinished(() => bundler.mockRestore())

    const paths = await hubEmail({ driver: "log" }).api.prepareTypes({ materialize: true, projectRoot: root })

    expect(bundler).toHaveBeenCalledTimes(1)
    expect(await readText(root, ".vitehub", "email", "templates", "welcome.mjs")).toContain("./_markdown.mjs")
    expect(await readText(root, ".vitehub", "email", "templates", "invoice.mjs")).toContain("./_markdown.mjs")
    expect(await readText(root, ".vitehub", "email", "templates", "nested~2Freceipt.mjs")).toContain("./_markdown.mjs")
    await expect(stat(join(root, ".vitehub", "email", "templates", "_markdown.mjs"))).resolves.toMatchObject({ size: expect.any(Number) })

    const welcome = await import(pathToFileURL(paths.welcome!).href) as { default: (data: { name: string }) => Promise<{ subject?: string, html: string, text: string }> }
    const invoice = await import(pathToFileURL(paths.invoice!).href) as { default: (data: { id: string, amount: string }) => Promise<{ subject?: string, html: string, text: string }> }
    const receipt = await import(pathToFileURL(paths["nested/receipt"]!).href) as { default: (data: { item: string }) => Promise<{ subject?: string, html: string, text: string }> }

    await expect(welcome.default({ name: "Ada" })).resolves.toEqual({ subject: "Welcome Ada", html: "<p>Hello <strong>Ada</strong></p>", text: "Hello **Ada**" })
    await expect(invoice.default({ id: "42", amount: "$10" })).resolves.toEqual({ subject: "Invoice 42", html: "<p>Amount: $10</p>", text: "Amount: $10" })
    await expect(receipt.default({ item: "Book" })).resolves.toEqual({ html: "<p>Receipt for Book</p>", text: "Receipt for Book" })
  })

  it("discovers every configured Email server directory", async () => {
    const root = await emailProject({
      "layers/first/server/emails/first.md": "First",
      "layers/second/server/emails/first/second.md": "Second",
    })
    const firstServerDir = join(root, "layers", "first", "server")
    const secondServerDir = join(root, "layers", "second", "server")
    const plugin = hubEmail({ driver: "resend" })
    await expect(plugin.api.prepareTypes({ materialize: true, projectRoot: root, serverDirs: [firstServerDir, secondServerDir] })).resolves.toEqual({
      "first/second": join(root, ".vitehub", "email", "templates", "first~2Fsecond.mjs"),
      first: join(root, ".vitehub", "email", "templates", "first.mjs"),
    })
  })

  it("discovers an Email-only project root above an app Vite root", async () => {
    const root = await emailProject({
      "app/package.json": JSON.stringify({ private: true }),
      "server/emails/welcome.md": "Welcome",
    })
    const appRoot = join(root, "app")
    const plugin = hostedEmail({ driver: "resend", hosting: "vercel" })
    const config = buildConfigHook(plugin)
    await expect(config({ root: appRoot })).resolves.toMatchObject({ resolve: { alias: [
      { find: EMAIL_DEFINITION_ID, replacement: join(root, ".vitehub", "email", "definition.mjs") },
      {
        find: /^#vitehub\/emails\/welcome$/,
        replacement: join(root, ".vitehub", "email", "templates", "welcome.mjs"),
      },
    ] } })
  })

  it("invalidates discovered source templates without materializing them", async () => {
    const root = await emailProject({ "server/emails/welcome.md": "Welcome" })
    const template = join(root, "server", "emails", "welcome.md")
    const plugin = hubEmail({ driver: "resend" })
    await plugin.api.prepareTypes({ projectRoot: root })

    const modules = [
      { id: `/@fs/${template}?email-template` },
      { id: `${template}?email-template` },
      { id: join(root, ".vitehub", "email", "preview.mjs") },
    ]
    const { invalidateModule, send, watcher } = attachFakeDevServer(plugin, modules)
    expect(watcher.add).toHaveBeenCalledWith([template])
    await writeFile(template, "Updated welcome")
    watcher.emit("change", template)
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    for (const module of modules) expect(invalidateModule).toHaveBeenCalledWith(module)
    await expect(readText(root, ".vitehub", "email", "preview.mjs")).resolves.toContain("Updated welcome")
    await expect(stat(join(root, ".vitehub", "email", "templates"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("builds templates with preserved Markdown attributes and renders those attributes to HTML", async () => {
    const source = "![Logo](/logo.png){:class=\"logo\"}\n\n# Status {:class=\"notice\"}"
    const root = await emailProject({ "server/emails/status.md": source })
    await hubEmail({ driver: "log" }).api.prepareTypes({ projectRoot: root })
    const { html } = await renderEmailMarkdown(source)
    expect(html).toMatch(/<img\b[^>]* class="logo"/)
    expect(html).toMatch(/<h1\b[^>]* class="notice"/)
  })

  it("serializes template refreshes and leaves relative references literal", async () => {
    const root = await emailProject({ "server/emails/monthly-recap.md": "Hello\n@../shared/footer.md" })
    const template = join(root, "server", "emails", "monthly-recap.md")
    const plugin = hostedEmail({ driver: "resend", hosting: "vercel" })
    await buildConfigHook(plugin)({ root })
    await resolvePlugin(plugin, root)

    const generatedModule = { id: join(root, ".vitehub", "email", "templates", "monthly-recap.mjs") }
    const { invalidateModule, logError, send, watcher } = attachFakeDevServer(plugin, [generatedModule])

    await writeFile(template, "Updated footer")
    watcher.emit("change", template)
    watcher.emit("change", template)

    await vi.waitFor(() => {
      expect(logError).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledOnce()
    }, { timeout: 5_000 })
    expect(invalidateModule).toHaveBeenCalledWith(generatedModule)
    expect(await readText(root, ".vitehub", "email", "templates", "monthly-recap.mjs")).toContain("Updated footer")

    await writeFile(template, "@../shared/missing.md")
    watcher.emit("change", template)
    watcher.emit("change", template)

    await vi.waitFor(() => {
      expect(logError).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledTimes(2)
    }, { timeout: 5_000 })
    expect(logError).not.toHaveBeenCalled()
    expect(watcher.add).not.toHaveBeenCalledWith(expect.arrayContaining([
      join(root, "server", "shared", "missing.md"),
    ]))
    expect(await readText(root, ".vitehub", "email", "templates", "monthly-recap.mjs")).toContain("@../shared/missing.md")

    await writeFile(template, "Hello {{ userName }}")
    watcher.emit("change", template)
    await vi.waitFor(() => {
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("server/emails/monthly-recap.md"))
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA"))
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("userName"))
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("{{ data.name }}"))
    }, { timeout: 5_000 })
  }, 15_000)

  it("uses the development Nitro preset instead of the deployment target", async () => {
    const root = await emailProject({ "server/emails/monthly-recap.md": "Initial template" })
    const template = join(root, "server", "emails", "monthly-recap.md")
    const plugin = hostedEmail({ driver: "resend", hosting: "cloudflare-module" })
    const config = buildConfigHook(plugin)

    expect(await config({ nitro: { preset: "node-server" } })).not.toHaveProperty("nitro")
    await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
    await resolvePlugin(plugin, root)

    expect(await loadConfiguredDefinition(plugin)).not.toContain("cloudflare:workers")

    const { send, watcher } = attachFakeDevServer(plugin)
    await writeFile(template, "Updated template")
    watcher.emit("change", template)

    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(await readText(root, ".vitehub", "email", "templates", "monthly-recap.mjs")).toContain("Updated template")
  })

  it("requires a callable send on the Cloudflare EMAIL binding", async () => {
    const root = await emailProject({
      "cloudflare-email.ts": "export class EmailMessage {}\n",
      "cloudflare-workers.ts": "export const env: Record<string, unknown> = {}\n",
    })
    const cloudflareWorkers = join(root, "cloudflare-workers.ts")
    const server = await openEmailServer(root, [hubEmail({ driver: "cloudflare", remote: true })], {
      nitro: { preset: "cloudflare-module" },
      resolve: { alias: { "cloudflare:workers": cloudflareWorkers, "cloudflare:email": join(root, "cloudflare-email.ts") } },
    })

    const { default: definition } = await server.ssrLoadModule(EMAIL_DEFINITION_ID)
    const { env: bindings } = await server.ssrLoadModule(cloudflareWorkers)
    expect(definition.canSend).toBe(false)
    bindings.EMAIL = "not a binding"
    expect(definition.canSend).toBe(false)
    bindings.EMAIL = { send: vi.fn() }
    expect(definition.canSend).toBe(true)
    expect(bindings.EMAIL.send).not.toHaveBeenCalled()
  })

  it("resolves a fresh Cloudflare credential for every send", async () => {
    const root = await emailProject({ "cloudflare-workers.ts": "export const env: Record<string, unknown> = {}\n" })
    const cloudflareWorkers = join(root, "cloudflare-workers.ts")
    const server = await openEmailServer(root, [resendApiKeyPlugin({ remote: true })], {
      nitro: { preset: "cloudflare-module" },
      resolve: { alias: { "cloudflare:workers": cloudflareWorkers } },
    })
    const authorizations: string[] = []
    stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
      authorizations.push(new Headers(init?.headers).get("authorization") ?? "")
      return Response.json({ id: `message-${authorizations.length}` })
    })

    const module = await server.ssrLoadModule(EMAIL_DEFINITION_ID) as { default: Parameters<typeof createEmail>[0] }
    const cloudflare = await server.ssrLoadModule(cloudflareWorkers) as { env: Record<string, unknown> }
    const client = createEmail(module.default)
    for (const apiKey of ["re_first", "re_second"]) {
      cloudflare.env.RESEND_API_KEY = apiKey
      await client.send({ from: "from@example.com", subject: "Runtime secret", text: "Hello", to: "to@example.com" })
    }
    expect(authorizations).toEqual(["Bearer re_first", "Bearer re_second"])
  })

  it("rejects unknown built-in driver names", () => {
    expect(() => hubEmail({ driver: "postmark" as "resend" })).toThrow('"resend", "posthog", "smtp", "cloudflare", "log", or the path of a driver module')
  })

  it("compiles a driver module with the app and passes it the resolved options", async () => {
    const root = await emailProject({
      "server/email-driver.mjs": [
        "export default options => ({",
        "  name: 'custom',",
        "  send: message => [undefined, { at: new Date(0), driver: 'custom', id: `${options.prefix}-${message.subject}` }],",
        "})",
        "",
      ].join("\n"),
    })
    stubEnv("CUSTOM_EMAIL_PREFIX", "custom-id")
    const plugin = hubEmail({
      driver: "./server/email-driver.mjs",
      options: { prefix: env({ source: env.source("CUSTOM_EMAIL_PREFIX") }) },
    })

    await resolvePlugin(plugin, root)

    const source = await loadConfiguredDefinition(plugin)
    expect(source).toContain('"../../server/email-driver.mjs"')
    expect(source).not.toContain("name:'custom'")
    expect(source).not.toContain("custom-id")
    const module = await importBuiltDefinition(plugin)
    expect(module.default.canSend).toBe(true)
    const [error, data] = await createEmail(module.default).send({ from: "app@example.com", subject: "hello", text: "Hi", to: "ada@example.com" })
    expect(error).toBeUndefined()
    expect(data).toEqual({ driver: "custom", id: "custom-id-hello" })
  })

  it("throws EMAIL_NOT_CONFIGURED with the driver name when a required option has no value", async () => {
    const root = await emailProject()
    stubEnv("RESEND_API_KEY", undefined)
    stubEnv("VITEHUB_OPTIONS_API_KEY", undefined)
    const plugin = resendApiKeyPlugin()

    await resolvePlugin(plugin, root)

    const module = await importBuiltDefinition(plugin)
    const send = createEmail(module.default).send({ from: "app@example.com", subject: "hello", text: "Hi", to: "ada@example.com" })
    await expect(send).rejects.toMatchObject({
      cause: { cause: { code: "ENV_REQUIRED_MISSING" }, code: "NOT_CONFIGURED", driver: "resend" },
      code: "EMAIL_NOT_CONFIGURED",
      message: "The options of the resend Email driver are not valid. Required Env value env.server.apiKey is missing. Set VITEHUB_OPTIONS_API_KEY or RESEND_API_KEY.",
    })
  })

  it("reads the provider key at runtime, so one build sends when the host sets it", async () => {
    const root = await emailProject()
    stubEnv("RESEND_API_KEY", undefined)
    stubEnv("VITEHUB_OPTIONS_API_KEY", undefined)
    const plugin = resendApiKeyPlugin()
    await resolvePlugin(plugin, root)
    const module = await importBuiltDefinition(plugin)
    const message = { from: "app@example.com", subject: "hello", text: "Hi", to: "ada@example.com" }

    expect(module.default.canSend).toBe(false)
    await expect(createEmail(module.default).send(message)).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED", message: expect.stringContaining("RESEND_API_KEY") })

    stubEnv("RESEND_API_KEY", "re_runtime")
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "sent-1" }))
    onTestFinished(() => fetchSpy.mockRestore())
    expect(module.default.canSend).toBe(true)
    expect(await createEmail(module.default).send(message)).toEqual([undefined, { driver: "resend", id: "sent-1" }])
    expect(new Headers(fetchSpy.mock.calls[0]![1]!.headers).get("authorization")).toBe("Bearer re_runtime")
  })

  it("resolves an extensionless driver module path", async () => {
    const root = await emailProject({
      "server/email-driver.ts": "export default () => ({ name: 'custom', send: () => [undefined, { at: new Date(), driver: 'custom', id: '1' }] })\n",
    })
    const plugin = hubEmail({ driver: "./server/email-driver" })

    await resolvePlugin(plugin, root)

    expect(await loadConfiguredDefinition(plugin)).toContain('"../../server/email-driver.ts"')
  })

  it("resolves a driver module from the framework project root instead of the Vite package root", async () => {
    const root = await emailProject({
      "frontend/package.json": JSON.stringify({ private: true }),
      "server/email-driver.ts": "export default () => ({ name: 'custom', send: () => {} })\n",
    })
    const frontend = join(root, "frontend")
    const plugin = hubEmail({ driver: "./server/email-driver.ts" })
    const config = { root: frontend, [VITEHUB_PROJECT_ROOT]: root, [VITEHUB_GENERATED_ROOT]: join(root, ".vitehub") }

    await buildConfigHook(plugin)(config)
    await resolvePlugin(plugin, frontend, config)

    expect(await loadConfiguredDefinition(plugin)).toContain('"../../server/email-driver.ts"')
  })

  it("names the missing file of a driver module", async () => {
    const root = await emailProject()
    const plugin = hubEmail({ driver: "./server/missing-driver.ts" })

    await expect(resolvePlugin(plugin, root)).rejects.toMatchObject({
      code: "EMAIL_DRIVER_MODULE_NOT_FOUND",
      why: `\`email.driver\` is "./server/missing-driver.ts", but ${join(root, "server", "missing-driver.ts")} does not exist.`,
    })
  })

  it("rejects secret defaults that would be included in build output", () => {
    expect(() => hubEmail({
      driver: "resend",
      options: {
        apiKey: env({ default: "re_build-secret", secret: true, source: env.source("RESEND_API_KEY") }),
      },
    })).toThrow("The secret Email option email.options.apiKey has a default")
  })

  it("rejects provider-backed options from the synchronous Email registry", () => {
    expect(() => hubEmail({
      driver: "resend",
      options: {
        auth: {
          apiKey: env({ secret: true, source: env.provider("secrets", "resend/api-key") }),
        },
      },
    })).toThrow("The Email option email.options.auth.apiKey uses `env.provider()`")
  })

  it("marks the package as noExternal for server environments", async () => {
    const plugin = hubEmail({ driver: "resend" })
    const config = buildConfigHook(plugin)
    const configEnvironment = functionHook(plugin.configEnvironment, "configEnvironment")

    expect(await config({})).toEqual({ ssr: { noExternal: ["@vite-hub/email"] } })
    expect(await config({ ssr: { noExternal: ["existing"] } })).toEqual({
      ssr: { noExternal: ["@vite-hub/email"] },
    })
    expect(await config({ ssr: { noExternal: ["@vite-hub/email"] } })).toEqual({ ssr: { noExternal: undefined } })
    expect(configEnvironment("client", {})).toBeUndefined()
    expect(configEnvironment("ssr", {})).toEqual({
      resolve: { noExternal: ["@vite-hub/email"] },
    })
  })
})

describe("unknown Email drivers", () => {
  it("keeps the driver list for a name that was never a driver", () => {
    expect(() => hubEmail({ driver: "postmark" } as never)).toThrow(expect.objectContaining({
      code: "EMAIL_UNKNOWN_DRIVER",
      fix: expect.stringContaining("driver: 'log'"),
      why: "The Email `driver` is \"postmark\". It must be \"resend\", \"posthog\", \"smtp\", \"cloudflare\", \"log\", or the path of a driver module that starts with \"./\" or \"../\".",
    }))
  })
})
