import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, posix } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { env } from "@vite-hub/env"
import * as rolldown from "@vite-hub/internal/build/rolldown"
import { VITEHUB_GENERATED_ROOT, VITEHUB_PROJECT_ROOT } from "@vite-hub/internal/build/vite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { build, createServer } from "vite"

import { hubWorkflow } from "@vite-hub/workflow/vite"

import { createEmail } from "../src/client.ts"
import { renderEmailMarkdown } from "../src/markdown.ts"
import { EMAIL_DEFINITION_ID, hubEmail, hubEmailOptionalPeerResolver, resolveEmailTemplateModulePath } from "../src/vite.ts"

const tempDirs: string[] = []

function functionHook(hook: unknown, name: string): Function {
  const handler: unknown = hook instanceof Function ? hook : Reflect.get(Object(hook), "handler")
  if (!(handler instanceof Function)) throw new TypeError(`Expected ${name} to be a Vite hook`)
  return handler
}

function buildConfigHook(plugin: { config?: unknown }): (config: Record<string, unknown>) => Promise<unknown> {
  const hook = functionHook(plugin.config, "config")
  return async config => hook(config, { command: "build", mode: "production" })
}

async function createTempProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-email-vite-"))
  tempDirs.push(root)
  await writeFile(join(root, "package.json"), JSON.stringify({ private: true }))
  return root
}

async function resolvePlugin(plugin: ReturnType<typeof hubEmail>, root: string): Promise<void> {
  await functionHook(plugin.configResolved, "configResolved")({ root })
}

function resolveDefinition(plugin: ReturnType<typeof hubEmail>): string | undefined {
  return functionHook(plugin.resolveId, "resolveId")(EMAIL_DEFINITION_ID)
}

function loadDefinition(plugin: ReturnType<typeof hubEmail>): string | undefined {
  return functionHook(plugin.load, "load")(`\0${EMAIL_DEFINITION_ID}`)
}

async function loadConfiguredDefinition(plugin: ReturnType<typeof hubEmail>): Promise<string> {
  const definition = plugin.api.getDefinition()
  if (!definition) throw new Error("Expected a configured Email definition")
  return await readFile(definition.handler, "utf8")
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

describe("hubEmail", () => {
  it("builds template sends without an Email Definition import warning", async () => {
    const root = await createTempProject()
    const entry = join(root, "server.mjs")
    const runtime = fileURLToPath(new URL("../dist/index.js", import.meta.url))
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await writeFile(join(root, "server", "emails", "welcome.md"), "---\nsubject: Welcome\n---\n\nHello!\n")
    await writeFile(entry, `export { email } from ${JSON.stringify(runtime)}\n`)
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
    const root = await createTempProject()
    const declaration = join(root, ".vitehub", "types", "email.d.ts")
    await mkdir(join(root, ".vitehub", "types"), { recursive: true })
    await writeFile(declaration, "stale declarations\n")

    await hubEmailOptionalPeerResolver().api.prepareTypes(root)

    await expect(readFile(declaration, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("preserves declarations owned by a separately installed Email plugin", async () => {
    const root = await createTempProject()
    const declaration = join(root, ".vitehub", "types", "email.d.ts")
    await mkdir(join(root, ".vitehub", "types"), { recursive: true })
    await writeFile(declaration, "owned declarations\n")
    const resolver = hubEmailOptionalPeerResolver()

    const configResolved = functionHook(resolver.configResolved, "configResolved")
    await configResolved({
      plugins: [{ name: "@vite-hub/email/vite" }, resolver],
      root,
    })

    await expect(readFile(declaration, "utf8")).resolves.toBe("owned declarations\n")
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
    const root = await createTempProject()
    const secret = "re_build-secret-sentinel"
    vi.stubEnv("RESEND_API_KEY", secret)
    const plugin = hubEmail({
      driver: "resend",
      options: {
        apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }),
      },
    })

    await resolvePlugin(plugin, root)

    const definition = plugin.api.getDefinition()
    expect(definition).toMatchObject({
      driver: "resend",
      name: "default",
    })
    expect(resolveDefinition(plugin)).toBe(`\0${EMAIL_DEFINITION_ID}`)
    expect(loadDefinition(plugin)).toContain(JSON.stringify(definition?.handler))
    const source = await loadConfiguredDefinition(plugin)
    expect(source).toContain("https://api.resend.com")
    expect(source).toContain("RESEND_API_KEY")
    expect(source).toMatch(/options(?:\.apiKey|\[["'`]apiKey["'`]\])\?\.unseal\(\)/)
    expect(source).not.toContain(secret)
  })

  it("preserves prototype-named options in the executable Email definition", async () => {
    const root = await createTempProject()
    const driver = join(root, "capture-driver.mjs")
    await writeFile(driver, "export default options => options\n")
    vi.stubEnv("EMAIL_PROTOTYPE_SECRET", "prototype-secret")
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
    try {
      await resolvePlugin(plugin, root)
    }
    finally {
      bundler.mockRestore()
    }

    const definition = plugin.api.getDefinition()!
    // SAFETY: the test driver returns the options supplied by the generated definition.
    const module = await import(pathToFileURL(definition.handler).href) as {
      default: { driver: () => Record<string, unknown> & { nested: Record<string, unknown> } }
    }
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
    const root = await createTempProject()
    const plugin = hubEmail({
      driver: "resend",
      options: {
        apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }),
      },
    })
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

  it("wires the Cloudflare Email driver to its Worker binding", async () => {
    const root = await createTempProject()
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
    expect(source).toContain("cloudflare:email")
    expect(source).toContain("binding:env.EMAIL")
    expect(source).toContain("EmailMessage")
    expect(source).not.toContain("fileURLToPath(import.meta.url)")
  })

  it("keeps one EMAIL binding when the project's Wrangler file also declares it", async () => {
    const root = await createTempProject()
    const serverDir = join(root, ".output", "server")
    const configFile = join(serverDir, "wrangler.json")
    await mkdir(serverDir, { recursive: true })
    const plugin = hubEmail({ driver: "cloudflare" })
    const compiled: Array<() => Promise<void>> = []
    plugin.nitro.setup({ hooks: { hook: (_name, callback) => compiled.push(callback) }, options: { output: { serverDir } } })
    await buildConfigHook(plugin)({ nitro: { preset: "cloudflare-module" } })
    const runCompiled = async () => {
      for (const callback of compiled) await callback()
      return JSON.parse(await readFile(configFile, "utf8")).send_email
    }

    await writeFile(configFile, JSON.stringify({ send_email: [{ name: "EMAIL" }, { name: "EMAIL", destination_address: "me@example.com" }, { name: "ALERTS" }] }))
    await expect(runCompiled()).resolves.toEqual([{ name: "EMAIL", destination_address: "me@example.com" }, { name: "ALERTS" }])

    await writeFile(configFile, JSON.stringify({ send_email: [{ name: "EMAIL" }, { name: "EMAIL" }] }))
    await expect(runCompiled()).resolves.toEqual([{ name: "EMAIL" }])

    await writeFile(configFile, JSON.stringify({ send_email: [{ name: "EMAIL" }] }))
    await expect(runCompiled()).resolves.toEqual([{ name: "EMAIL" }])
  })

  it("leaves EMAIL bindings that the project declares in Nitro config", async () => {
    const root = await createTempProject()
    const serverDir = join(root, ".output", "server")
    const configFile = join(serverDir, "wrangler.json")
    await mkdir(serverDir, { recursive: true })
    const plugin = hubEmail({ driver: "cloudflare" })
    const compiled: Array<() => Promise<void>> = []
    plugin.nitro.setup({ hooks: { hook: (_name, callback) => compiled.push(callback) }, options: { output: { serverDir } } })
    await buildConfigHook(plugin)({ nitro: { preset: "cloudflare-module", cloudflare: { wrangler: { send_email: [{ name: "EMAIL" }] } } } })

    const source = JSON.stringify({ send_email: [{ name: "EMAIL" }, { name: "EMAIL" }] })
    await writeFile(configFile, source)
    for (const callback of compiled) await callback()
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
    const root = await createTempProject()
    const plugin = hubEmail({ driver: "smtp", options: { host: "smtp.example.com" } })
    await buildConfigHook(plugin)({ root })

    await expect(resolvePlugin(plugin, root)).rejects.toThrow(expect.objectContaining({ code: "EMAIL_SMTP_NODEMAILER_MISSING" }))
  })

  it("leaves nodemailer for the app build to resolve", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "node_modules"), { recursive: true })
    await symlink(fileURLToPath(new URL("../node_modules/nodemailer", import.meta.url)), join(root, "node_modules", "nodemailer"), "dir")
    vi.stubEnv("SMTP_HOST", undefined)
    vi.stubEnv("VITEHUB_OPTIONS_HOST", undefined)
    const plugin = hubEmail({ driver: "smtp", options: { host: env({ optional: true, source: env.source("SMTP_HOST") }) } })
    await buildConfigHook(plugin)({ root })
    await resolvePlugin(plugin, root)

    const source = await loadConfiguredDefinition(plugin)
    expect(source).toMatch(/import\(["'`]nodemailer["'`]\)/)
    expect(source).not.toContain("etherealWeb")
    const { default: definition } = await import(pathToFileURL(plugin.api.getDefinition()!.handler).href)
    expect(definition.canSend).toBe(false)
    vi.stubEnv("SMTP_HOST", "smtp.example.com")
    expect(definition.canSend).toBe(true)
  })

  it("rejects the Cloudflare Email driver on non-Cloudflare hosts", async () => {
    const plugin = hubEmail({ driver: "cloudflare" })
    const config = buildConfigHook(plugin)

    await expect(config({ nitro: { preset: "vercel" } })).rejects.toThrow("The \"cloudflare\" driver needs a Cloudflare host.")
  })

  it("loads only discovered Email template modules", async () => {
    const root = await createTempProject()
    const template = join(root, "server", "emails", "welcome.md")
    const unrelated = join(root, "prompt.template.md")
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await writeFile(template, "Hello {{ data.name }}")
    await writeFile(unrelated, "Other template")
    const plugin = hubEmail({ driver: "resend" })
    await plugin.api.prepareTypes({ projectRoot: root })
    const load = functionHook(plugin.load, "load")

    expect(await load(`${unrelated}?email-template`)).toBeUndefined()
    expect(await load(`/@fs/${unrelated}?email-template`)).toBeUndefined()
    const id = await functionHook(plugin.resolveId, "resolveId")("#vitehub/emails/welcome")
    expect(await load(id)).toContain("Hello {{ data.name }}")
  })

  it("generates exact virtual module types for discovered Email templates", async () => {
    const root = await createTempProject()
    const template = join(root, "server", "emails", "monthly-recap.md")
    const nestedTemplate = join(root, "server", "emails", "monthly-recap", "index.mjs", "detail.md")
    await mkdir(join(root, "server", "emails", "monthly-recap", "index.mjs"), { recursive: true })
    await writeFile(template, '---\nsubject: \'Your recap for `{{ data.month }}` :insert{:markdown="data.ignored"}\'\n---\n\nHello there')
    await writeFile(nestedTemplate, "Nested detail")
    await mkdir(join(root, "server", "emails", "_partials"), { recursive: true })
    await writeFile(join(root, "server", "emails", "_layout.md"), "Layout")
    await writeFile(join(root, "server", "emails", "_partials", "footer.md"), "Footer")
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
    const root = await createTempProject()
    const file = join(root, "server", "emails", "analysis-error.md")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, "Strata could not complete the run for `{{ repoPath }}`.\n\n```text\n{{ errorMessage }}\n```\n\n[Open the analysis]({{ resultUrl }})\n")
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
    expect(await readFile(join(root, ".vitehub", "types", "email-templates.d.ts"), "utf8")).toContain("\"repoPath\": string | number | boolean")
  })

  it.each(["title: Hi", "subject: [Hi]"])("reports invalid template frontmatter: %s", async (frontmatter) => {
    const root = await createTempProject()
    const file = join(root, "server", "emails", "welcome.md")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, `---\n${frontmatter}\n---\n\nHello there`)

    await expect(hubEmail({ driver: "log" }).api.prepareTypes({ projectRoot: root })).rejects.toMatchObject({
      code: "EMAIL_TEMPLATE_FRONTMATTER_INVALID",
      message: expect.stringContaining("server/emails/welcome.md"),
    })
  })

  it("materializes templates before Cloudflare builds", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await writeFile(join(root, "server", "emails", "monthly-recap.md"), "Hello there")
    // SAFETY: hosting is a test-only internal option accepted by hubEmail.
    const plugin = hubEmail({
      driver: "cloudflare",
      hosting: "cloudflare-module",
    } as Parameters<typeof hubEmail>[0])
    const config = buildConfigHook(plugin)

    expect(await config({ root })).toMatchObject({ resolve: { alias: [
      { find: EMAIL_DEFINITION_ID, replacement: join(root, ".vitehub", "email", "definition.mjs") },
      {
        find: /^#vitehub\/emails\/monthly-recap$/,
        replacement: join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"),
      },
    ] } })
    await resolvePlugin(plugin, root)

    expect(await readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .toContain("Hello there")
    const buildStart = functionHook(plugin.buildStart, "buildStart")
    const addWatchFile = vi.fn()
    await buildStart.call({ addWatchFile })
    expect(addWatchFile).toHaveBeenCalledWith(join(root, "server", "emails"))
    await writeFile(join(root, "server", "emails", "monthly-recap.md"), "Updated template")
    await buildStart.call({ addWatchFile: vi.fn() })
    expect(await readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .toContain("Updated template")
  })

  it("exposes its generated definition to explicitly selected Vercel Workflows", async () => {
    const root = await createTempProject()
    // SAFETY: workflowDriver is a test-only internal option accepted by hubEmail.
    const plugin = hubEmail({
      driver: "resend",
      workflowDriver: "vercel",
    } as Parameters<typeof hubEmail>[0])
    const config = buildConfigHook(plugin)

    expect(await config({ root })).toMatchObject({ resolve: { alias: [
      { find: EMAIL_DEFINITION_ID, replacement: join(root, ".vitehub", "email", "definition.mjs") },
    ] } })
  })

  it("exposes its generated definition to directly composed Vercel Workflows", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await writeFile(join(root, "server", "emails", "monthly-recap.md"), "Hello there")
    await symlink(join(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), process.platform === "win32" ? "junction" : "dir")
    const workflow = hubWorkflow({ driver: "vercel" })
    const server = await createServer({
      appType: "custom",
      configFile: false,
      plugins: [
        hubEmail({ driver: "resend" }),
        workflow,
      ],
      root,
      server: { middlewareMode: true },
    })
    try {
      expect(server.config.plugins.find(plugin => plugin.name === "@vite-hub/email/vite"))
        .toHaveProperty("api.getDefinition")
      const contributions = await Promise.all([
        workflow.vitehub?.workflow?.prepareScheduleRuntime?.(),
        workflow.vitehub?.workflow?.prepareScheduleRuntime?.(),
      ])
      expect(contributions[0]).toMatchObject({
        bundleAlias: {
          [EMAIL_DEFINITION_ID]: join(root, ".vitehub", "email", "definition.mjs"),
          "#vitehub/emails/monthly-recap": join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"),
        },
      })
      expect(contributions[1]).toMatchObject({ bundleAlias: contributions[0]?.bundleAlias })
      await expect(readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
        .resolves.toContain("Hello there")
    }
    finally {
      await server.close()
    }
  })

  it("renders Email templates in development and materialized output without a Markdown import plugin", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "server/emails"), { recursive: true })
    await mkdir(join(root, "server/shared"), { recursive: true })
    await writeFile(join(root, "server/emails/welcome.md"), "Hello {{ data.name }}\n\n@../shared/policy.md")
    await writeFile(join(root, "server/shared/policy.md"), "::if{ready}\nReady for review.\n::else\nPending.\n::")
    const plugin = hubEmail({ driver: "resend" })
    const server = await createServer({
      appType: "custom",
      configFile: false,
      plugins: [plugin],
      root,
      server: { middlewareMode: true },
    })
    try {
      // SAFETY: Email template modules export a renderer with these explicit data inputs.
      const development = await server.ssrLoadModule("#vitehub/emails/welcome") as { default: (data: { name: string, ready: boolean }) => Promise<{ html: string, text: string }> }
      await expect(development.default({ name: "*Draft*", ready: false })).resolves.toEqual({ html: "<p>Hello *Draft*</p>\n<p>@../shared/policy.md</p>", text: "Hello \\*Draft\\*\n\n@../shared/policy.md" })
      await server.close()
      const paths = await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
      await rm(join(root, "server"), { recursive: true })
      // SAFETY: prepareTypes materializes the same Email renderer contract for deployment.
      const deployed = await import(pathToFileURL(paths.welcome!).href) as typeof development
      await expect(deployed.default({ name: "Team", ready: true })).resolves.toMatchObject({ text: "Hello Team\n\n@../shared/policy.md" })
    }
    finally {
      await server.close()
    }
  })

  it("materializes templates before Nuxt writes the tsconfig files that the app tsconfig.json references", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await Promise.all([
      writeFile(join(root, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: "./.nuxt/tsconfig.app.json" }, { path: "./.nuxt/tsconfig.server.json" }] })),
      writeFile(join(root, "server", "emails", "welcome.md"), "Hello {{ data.name }}"),
    ])

    const paths = await hubEmail({ driver: "resend" }).api.prepareTypes({ materialize: true, projectRoot: root })

    // SAFETY: prepareTypes materializes each template as a module that exports its renderer.
    const template = await import(pathToFileURL(paths.welcome!).href) as { default: (data: { name: string }) => Promise<{ html: string, text: string }> }
    await expect(template.default({ name: "ViteHub" })).resolves.toEqual({ html: "<p>Hello ViteHub</p>", text: "Hello ViteHub" })
  })

  it("bundles the Email definition before Nuxt writes the tsconfig files that the app tsconfig.json references", async () => {
    const root = await createTempProject()
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: "./.nuxt/tsconfig.app.json" }, { path: "./.nuxt/tsconfig.server.json" }] }))
    const plugin = hubEmail({ driver: "cloudflare" })
    await buildConfigHook(plugin)({ nitro: { preset: "cloudflare-module" } })

    await resolvePlugin(plugin, root)

    expect(await loadConfiguredDefinition(plugin)).toMatch(/from\s*"cloudflare:workers"/)
  })

  it("resolves nested standalone host templates through exact aliases", async () => {
    const root = await createTempProject()
    const parentTemplate = join(root, "server", "emails", "monthly.md")
    const nestedTemplate = join(root, "server", "emails", "monthly", "detail.md")
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await writeFile(parentTemplate, "Monthly")
    const server = await createServer({
      appType: "custom",
      configFile: false,
      // SAFETY: hosting is a test-only internal option accepted by hubEmail.
      plugins: [hubEmail({ driver: "resend", hosting: "vercel" } as Parameters<typeof hubEmail>[0])],
      root,
      server: { middlewareMode: true },
    })
    try {
      await mkdir(join(root, "server", "emails", "monthly"))
      await writeFile(nestedTemplate, "Nested detail")
      expect((await server.pluginContainer.resolveId("#vitehub/emails/monthly/detail"))?.id)
        .toBe(`${posix.join("/@fs", nestedTemplate.replaceAll("\\", "/"))}?email-template`)
    }
    finally {
      await server.close()
    }
  })

  it("drains active and queued template refreshes and removes listeners on close", async () => {
    const root = await createTempProject()
    const template = join(root, "server", "emails", "welcome.md")
    await mkdir(dirname(template), { recursive: true })
    await writeFile(template, "Initial template")
    const plugin = hubEmail({ driver: "resend" })
    await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
    await resolvePlugin(plugin, root)
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
    const send = vi.fn()
    const logError = vi.fn()
    functionHook(plugin.configureServer, "configureServer")({
      config: { logger: { error: logError } },
      middlewares: { use: vi.fn() },
      moduleGraph: { idToModuleMap: new Map(), invalidateModule: vi.fn() },
      watcher,
      ws: { send },
    })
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
    try {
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
      expect(await readFile(join(root, ".vitehub", "email", "templates", "welcome.mjs"), "utf8"))
        .toContain("Latest template")
      expect(bundler).toHaveBeenCalledTimes(2)
    }
    finally {
      resume()
      await closing
      bundler.mockRestore()
    }
  })

  it("discovers every configured Email server directory", async () => {
    const root = await createTempProject()
    const firstServerDir = join(root, "layers", "first", "server")
    const secondServerDir = join(root, "layers", "second", "server")
    await mkdir(join(firstServerDir, "emails"), { recursive: true })
    await mkdir(join(secondServerDir, "emails", "first"), { recursive: true })
    await writeFile(join(firstServerDir, "emails", "first.md"), "First")
    await writeFile(join(secondServerDir, "emails", "first", "second.md"), "Second")
    const plugin = hubEmail({ driver: "resend" })
    await expect(plugin.api.prepareTypes({ materialize: true, projectRoot: root, serverDirs: [firstServerDir, secondServerDir] })).resolves.toEqual({
      "first/second": join(root, ".vitehub", "email", "templates", "first~2Fsecond.mjs"),
      first: join(root, ".vitehub", "email", "templates", "first.mjs"),
    })
  })

  it("discovers an Email-only project root above an app Vite root", async () => {
    const root = await createTempProject()
    const appRoot = join(root, "app")
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await mkdir(appRoot)
    await writeFile(join(appRoot, "package.json"), JSON.stringify({ private: true }))
    await writeFile(join(root, "server", "emails", "welcome.md"), "Welcome")
    // SAFETY: hosting is a test-only internal option accepted by hubEmail.
    const plugin = hubEmail({ driver: "resend", hosting: "vercel" } as Parameters<typeof hubEmail>[0])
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
    const root = await createTempProject()
    const template = join(root, "server", "emails", "welcome.md")
    await mkdir(dirname(template), { recursive: true })
    await writeFile(template, "Welcome")
    const plugin = hubEmail({ driver: "resend" })
    await plugin.api.prepareTypes({ projectRoot: root })

    const handlers = new Map<string, (file: string) => void>()
    const modules = [
      { id: `/@fs/${template}?email-template` },
      { id: `${template}?email-template` },
      { id: join(root, ".vitehub", "email", "preview.mjs") },
    ]
    const invalidateModule = vi.fn()
    const add = vi.fn()
    const send = vi.fn()
    functionHook(plugin.configureServer, "configureServer")({
      config: { logger: { error: vi.fn() } },
      middlewares: { use: vi.fn() },
      moduleGraph: {
        idToModuleMap: new Map(modules.map(module => [module.id, module])),
        invalidateModule,
      },
      watcher: {
        add,
        on: (event: string, handler: (file: string) => void) => handlers.set(event, handler),
      },
      ws: { send },
    })
    expect(add).toHaveBeenCalledWith([template])
    await writeFile(template, "Updated welcome")
    handlers.get("change")?.(template)
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    for (const module of modules) expect(invalidateModule).toHaveBeenCalledWith(module)
    await expect(readFile(join(root, ".vitehub", "email", "preview.mjs"), "utf8")).resolves.toContain("Updated welcome")
    await expect(stat(join(root, ".vitehub", "email", "templates"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("builds templates with preserved Markdown attributes and renders those attributes to HTML", async () => {
    const root = await createTempProject()
    const file = join(root, "server", "emails", "status.md")
    const source = "![Logo](/logo.png){:class=\"logo\"}\n\n# Status {:class=\"notice\"}"
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, source)
    await hubEmail({ driver: "log" }).api.prepareTypes({ projectRoot: root })
    const { html } = await renderEmailMarkdown(source)
    expect(html).toMatch(/<img\b[^>]* class="logo"/)
    expect(html).toMatch(/<h1\b[^>]* class="notice"/)
  })

  it("serializes template refreshes and leaves relative references literal", async () => {
    const root = await createTempProject()
    const templatesRoot = join(root, "server", "emails")
    const template = join(templatesRoot, "monthly-recap.md")
    await mkdir(templatesRoot, { recursive: true })
    await writeFile(template, "Hello\n@../shared/footer.md")
    // SAFETY: hosting is a test-only internal option accepted by hubEmail.
    const plugin = hubEmail({
      driver: "resend",
      hosting: "vercel",
    } as Parameters<typeof hubEmail>[0])
    const config = buildConfigHook(plugin)
    await config({ root })
    await resolvePlugin(plugin, root)

    const handlers = new Map<string, (file: string) => void>()
    const send = vi.fn()
    const logError = vi.fn()
    const addWatchPaths = vi.fn()
    const generatedModule = { id: join(root, ".vitehub", "email", "templates", "monthly-recap.mjs") }
    const invalidateModule = vi.fn()
    const configureServer = functionHook(plugin.configureServer, "configureServer")
    configureServer({
      config: { logger: { error: logError } },
      middlewares: { use: vi.fn() },
      moduleGraph: {
        idToModuleMap: new Map([[generatedModule.id, generatedModule]]),
        invalidateModule,
      },
      watcher: {
        add: addWatchPaths,
        on: (event: string, handler: (file: string) => void) => handlers.set(event, handler),
      },
      ws: { send },
    })

    await writeFile(template, "Updated footer")
    handlers.get("change")?.(template)
    handlers.get("change")?.(template)

    await vi.waitFor(() => {
      expect(logError).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledOnce()
    }, { timeout: 5_000 })
    expect(invalidateModule).toHaveBeenCalledWith(generatedModule)
    expect(await readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .toContain("Updated footer")

    await writeFile(template, "@../shared/missing.md")
    handlers.get("change")?.(template)
    handlers.get("change")?.(template)

    await vi.waitFor(() => {
      expect(logError).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledTimes(2)
    }, { timeout: 5_000 })
    expect(logError).not.toHaveBeenCalled()
    expect(addWatchPaths).not.toHaveBeenCalledWith(expect.arrayContaining([
      join(root, "server", "shared", "missing.md"),
    ]))
    expect(await readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .toContain("@../shared/missing.md")

    await writeFile(template, "Hello {{ userName }}")
    handlers.get("change")?.(template)
    await vi.waitFor(() => {
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("server/emails/monthly-recap.md"))
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA"))
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("userName"))
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("{{ data.name }}"))
    }, { timeout: 5_000 })
  }, 15_000)

  it("uses the development Nitro preset instead of the deployment target", async () => {
    const root = await createTempProject()
    const template = join(root, "server", "emails", "monthly-recap.md")
    await mkdir(join(root, "server", "emails"), { recursive: true })
    await writeFile(template, "Initial template")
    // SAFETY: hosting is a test-only internal option accepted by hubEmail.
    const plugin = hubEmail({
      driver: "resend",
      hosting: "cloudflare-module",
    } as Parameters<typeof hubEmail>[0])
    const config = buildConfigHook(plugin)

    expect(await config({ nitro: { preset: "node-server" } })).not.toHaveProperty("nitro")
    await plugin.api.prepareTypes({ materialize: true, projectRoot: root })
    await resolvePlugin(plugin, root)

    expect(await loadConfiguredDefinition(plugin)).not.toContain("cloudflare:workers")

    const handlers = new Map<string, (file: string) => void>()
    const send = vi.fn()
    const configureServer = functionHook(plugin.configureServer, "configureServer")
    configureServer({
      config: { logger: { error: vi.fn() } },
      middlewares: { use: vi.fn() },
      moduleGraph: { idToModuleMap: new Map(), invalidateModule: vi.fn() },
      watcher: {
        add: vi.fn(),
        on: (event: string, handler: (file: string) => void) => handlers.set(event, handler),
      },
      ws: { send },
    })
    await writeFile(template, "Updated template")
    handlers.get("change")?.(template)

    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(await readFile(join(root, ".vitehub", "email", "templates", "monthly-recap.mjs"), "utf8"))
      .toContain("Updated template")
  })

  it("requires a callable send on the Cloudflare EMAIL binding", async () => {
    const root = await createTempProject()
    const cloudflareWorkers = join(root, "cloudflare-workers.ts")
    const cloudflareEmail = join(root, "cloudflare-email.ts")
    await writeFile(cloudflareWorkers, "export const env: Record<string, unknown> = {}\n")
    await writeFile(cloudflareEmail, "export class EmailMessage {}\n")
    const server = await createServer({
      appType: "custom",
      configFile: false,
      nitro: { preset: "cloudflare-module" },
      plugins: [hubEmail({ driver: "cloudflare", remote: true })],
      resolve: { alias: { "cloudflare:workers": cloudflareWorkers, "cloudflare:email": cloudflareEmail } },
      root,
      server: { middlewareMode: true },
    } as never)

    try {
      const { default: definition } = await server.ssrLoadModule(EMAIL_DEFINITION_ID)
      const { env: bindings } = await server.ssrLoadModule(cloudflareWorkers)
      expect(definition.canSend).toBe(false)
      bindings.EMAIL = "not a binding"
      expect(definition.canSend).toBe(false)
      bindings.EMAIL = { send: vi.fn() }
      expect(definition.canSend).toBe(true)
      expect(bindings.EMAIL.send).not.toHaveBeenCalled()
    }
    finally {
      await server.close()
    }
  })

  it("resolves a fresh Cloudflare credential for every send", async () => {
    const root = await createTempProject()
    const cloudflareWorkers = join(root, "cloudflare-workers.ts")
    await writeFile(cloudflareWorkers, [
      "export const env: Record<string, unknown> = {}",
      "",
    ].join("\n"))
    // SAFETY: runtimeEnvImport is a test-only internal option accepted by hubEmail.
    const server = await createServer({
      appType: "custom",
      configFile: false,
      nitro: { preset: "cloudflare-module" },
      plugins: [hubEmail({
        driver: "resend",
        options: {
          apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }),
        },
        remote: true,
      })],
      resolve: { alias: { "cloudflare:workers": cloudflareWorkers } },
      root,
      server: { middlewareMode: true },
    } as never)
    const authorizations: string[] = []
    vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
      authorizations.push(new Headers(init?.headers).get("authorization") ?? "")
      return Response.json({ id: `message-${authorizations.length}` })
    })

    try {
      // SAFETY: the generated Email definition module exports the createEmail definition shape.
      const module = await server.ssrLoadModule(EMAIL_DEFINITION_ID) as { default: Parameters<typeof createEmail>[0] }
      // SAFETY: the test fixture exports a mutable Cloudflare env record.
      const cloudflare = await server.ssrLoadModule(cloudflareWorkers) as { env: Record<string, unknown> }
      const client = createEmail(module.default)
      for (const apiKey of ["re_first", "re_second"]) {
        cloudflare.env.RESEND_API_KEY = apiKey
        await client.send({ from: "from@example.com", subject: "Runtime secret", text: "Hello", to: "to@example.com" })
      }
      expect(authorizations).toEqual(["Bearer re_first", "Bearer re_second"])
    }
    finally {
      await server.close()
      vi.unstubAllGlobals()
    }
  })

  it("rejects unknown built-in driver names", () => {
    // SAFETY: this deliberately bypasses the public union to cover runtime validation.
    expect(() => hubEmail({ driver: "postmark" as "resend" })).toThrow('"resend", "smtp", "cloudflare", "log", or the path of a driver module')
  })

  it("compiles a driver module with the app and passes it the resolved options", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "server", "email-driver.mjs"), [
      "export default options => ({",
      "  name: 'custom',",
      "  send: message => [undefined, { at: new Date(0), driver: 'custom', id: `${options.prefix}-${message.subject}` }],",
      "})",
      "",
    ].join("\n"))
    vi.stubEnv("CUSTOM_EMAIL_PREFIX", "custom-id")
    const plugin = hubEmail({
      driver: "./server/email-driver.mjs",
      options: { prefix: env({ source: env.source("CUSTOM_EMAIL_PREFIX") }) },
    })

    await resolvePlugin(plugin, root)

    const source = await loadConfiguredDefinition(plugin)
    expect(source).toContain('"../../server/email-driver.mjs"')
    expect(source).not.toContain("name:'custom'")
    expect(source).not.toContain("custom-id")
    const definition = plugin.api.getDefinition()!
    // SAFETY: the generated definition default-exports `{ driver, canSend }`.
    const module = await import(pathToFileURL(definition.handler).href) as { default: Parameters<typeof createEmail>[0] & { canSend: boolean } }
    expect(module.default.canSend).toBe(true)
    const [error, data] = await createEmail(module.default).send({ from: "app@example.com", subject: "hello", text: "Hi", to: "ada@example.com" })
    expect(error).toBeUndefined()
    expect(data).toEqual({ driver: "custom", id: "custom-id-hello" })
  })

  it("throws EMAIL_NOT_CONFIGURED with the driver name when a required option has no value", async () => {
    const root = await createTempProject()
    vi.stubEnv("RESEND_API_KEY", undefined)
    vi.stubEnv("VITEHUB_OPTIONS_API_KEY", undefined)
    const plugin = hubEmail({
      driver: "resend",
      options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) },
    })

    await resolvePlugin(plugin, root)

    const definition = plugin.api.getDefinition()!
    // SAFETY: the generated definition default-exports the createEmail definition shape.
    const module = await import(pathToFileURL(definition.handler).href) as { default: Parameters<typeof createEmail>[0] }
    const send = createEmail(module.default).send({ from: "app@example.com", subject: "hello", text: "Hi", to: "ada@example.com" })
    await expect(send).rejects.toMatchObject({
      cause: { cause: { code: "ENV_REQUIRED_MISSING" }, code: "NOT_CONFIGURED", driver: "resend" },
      code: "EMAIL_NOT_CONFIGURED",
      message: "The options of the resend Email driver are not valid. Required Env value env.server.apiKey is missing. Set VITEHUB_OPTIONS_API_KEY or RESEND_API_KEY.",
    })
  })

  it("reads the provider key at runtime, so one build sends when the host sets it", async () => {
    const root = await createTempProject()
    vi.stubEnv("RESEND_API_KEY", undefined)
    vi.stubEnv("VITEHUB_OPTIONS_API_KEY", undefined)
    const plugin = hubEmail({
      driver: "resend",
      options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) },
    })
    await resolvePlugin(plugin, root)
    // SAFETY: the generated definition default-exports the createEmail definition shape with `canSend`.
    const module = await import(pathToFileURL(plugin.api.getDefinition()!.handler).href) as { default: Parameters<typeof createEmail>[0] & { canSend: boolean } }
    const message = { from: "app@example.com", subject: "hello", text: "Hi", to: "ada@example.com" }

    expect(module.default.canSend).toBe(false)
    await expect(createEmail(module.default).send(message)).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED", message: expect.stringContaining("RESEND_API_KEY") })

    vi.stubEnv("RESEND_API_KEY", "re_runtime")
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "sent-1" }))
    try {
      expect(module.default.canSend).toBe(true)
      expect(await createEmail(module.default).send(message)).toEqual([undefined, { driver: "resend", id: "sent-1" }])
      expect(new Headers(fetchSpy.mock.calls[0]![1]!.headers).get("authorization")).toBe("Bearer re_runtime")
    }
    finally {
      fetchSpy.mockRestore()
    }
  })

  it("resolves an extensionless driver module path", async () => {
    const root = await createTempProject()
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "server", "email-driver.ts"), "export default () => ({ name: 'custom', send: () => [undefined, { at: new Date(), driver: 'custom', id: '1' }] })\n")
    const plugin = hubEmail({ driver: "./server/email-driver" })

    await resolvePlugin(plugin, root)

    expect(await loadConfiguredDefinition(plugin)).toContain('"../../server/email-driver.ts"')
  })

  it("resolves a driver module from the framework project root instead of the Vite package root", async () => {
    const root = await createTempProject()
    const frontend = join(root, "frontend")
    const driverPath = join(root, "server", "email-driver.ts")
    await mkdir(frontend, { recursive: true })
    await mkdir(dirname(driverPath), { recursive: true })
    await writeFile(join(frontend, "package.json"), JSON.stringify({ private: true }))
    await writeFile(driverPath, "export default () => ({ name: 'custom', send: () => {} })\n")
    const plugin = hubEmail({ driver: "./server/email-driver.ts" })
    const config = { root: frontend, [VITEHUB_PROJECT_ROOT]: root, [VITEHUB_GENERATED_ROOT]: join(root, ".vitehub") }

    await buildConfigHook(plugin)(config)
    await functionHook(plugin.configResolved, "configResolved")(config)

    expect(await loadConfiguredDefinition(plugin)).toContain('"../../server/email-driver.ts"')
  })

  it("names the missing file of a driver module", async () => {
    const root = await createTempProject()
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

describe("renamed Email drivers", () => {
  it("names the new driver for the former cloudflare-email", () => {
    // SAFETY: An app config without types passes the former driver name.
    expect(() => hubEmail({ driver: "cloudflare-email" } as never)).toThrow(expect.objectContaining({
      code: "EMAIL_UNKNOWN_DRIVER",
      fix: expect.stringContaining("email: { driver: \"cloudflare\" }"),
      why: expect.stringContaining("renamed this driver to \"cloudflare\""),
    }))
  })

  it("keeps the driver list for a name that was never a driver", () => {
    // SAFETY: An app config without types passes an unknown driver name.
    expect(() => hubEmail({ driver: "postmark" } as never)).toThrow(expect.objectContaining({
      code: "EMAIL_UNKNOWN_DRIVER",
      fix: expect.stringContaining("driver: 'log'"),
      why: "The Email `driver` is \"postmark\". It must be \"resend\", \"smtp\", \"cloudflare\", \"log\", or the path of a driver module that starts with \"./\" or \"../\".",
    }))
  })
})
