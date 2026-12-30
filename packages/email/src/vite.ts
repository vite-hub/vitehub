import { installStandaloneOperationRpc, publishStandaloneOperationServer } from "@vite-hub/internal/operations-vite"
import { ownModule } from "@vite-hub/internal/build/paths"
import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { createRuntimeEnvRegistry } from "@vite-hub/env/vite"
import { emailDeploymentEnv } from "./deployment-env.ts"
import { emailServerEnv } from "./server-env.ts"
import { resolveViteHubBundleDefines } from "@vite-hub/internal/build/bundle-options"
import { collapseWranglerConfigFile, wranglerEntrySpecs } from "@vite-hub/internal/build/cloudflare"
import { bundleEsmEntry } from "@vite-hub/internal/build/rolldown"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { mergeNitroExternal } from "@vite-hub/internal/nitro-kit"
import { assertNoBindingsInCode, inferMarkdownTemplateDataType } from "@vite-hub/markdown-template/internal/vite"
import { contributeServerEnv, createNoExternalAddition, hasNitroConfigContext, isServerEnvironment, resolveViteHubGeneratedRoot, resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { resolveHost } from "@vite-hub/internal/hosting"
import { isRecord } from "@vite-hub/internal/object"
import { isPathInside } from "@vite-hub/internal/paths"
import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"

import type { EnvRuntimeConfigOptions, EnvRuntimeRegistry } from "@vite-hub/env"
import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { ViteHubProviderImportContributor } from "@vite-hub/internal/build/vite"
import type { ViteHubCliPluginMetadata } from "@vite-hub/internal/cli"
import type { OperationContributionEntry } from "@vite-hub/internal/operations"
import type { Plugin } from "vite"
import { emailErrorDiagnostics } from "./error-diagnostics.ts"
import { parseEmailMarkdown } from "./frontmatter.ts"
import { discoverEmailTemplates } from "./templates.ts"
import { compileEmailVueTemplates, emailTemplateFileName, hostVuePluginOptions, isVueEmailTemplate } from "./vue-compile.ts"
import { disposeEmailOutbox } from "./runtime/outbox.ts"
import { emailCaptureKey } from "./runtime/capture.ts"

import type { EmailTemplate } from "./templates.ts"
import type { EmailVueBuildOptions } from "./vue-compile.ts"

const operationsModule = ownModule(import.meta.url, "operations")

function resolveEmailProjectRoot(config: { root?: string, [VITEHUB_PROJECT_ROOT]?: string }): string {
  return resolveViteHubProjectRoot(config.root ?? process.cwd(), { projectRoot: config[VITEHUB_PROJECT_ROOT] })
}

export { emailConsoleSection } from "./console.ts"

export const EMAIL_DEFINITION_ID = "#vitehub/email/definition"
export const EMAIL_VITE_PLUGIN_NAME = "@vite-hub/email/vite"

const resolvedEmailDefinitionId = `\0${EMAIL_DEFINITION_ID}`
const EMAIL_RESOLVE_ID_PATTERN = /^#vitehub\/(?:email\/definition$|emails\/)/
const EMAIL_LOAD_ID_PATTERN = /^\0#vitehub\/email\/definition$|\?email-template$/
const noExternalAddition = createNoExternalAddition("@vite-hub/email")
const resolvePackageImport = createRequire(import.meta.url).resolve
const normalizeTemplateModulePath = (id: string) => {
  const path = id.split(/[?#]/, 1)[0]
  if (!path.startsWith("/@fs/")) return path
  const file = path.slice(5)
  const normalized = (/^\/?[A-Za-z]:[\\/]/.test(file) ? file.replace(/^\//, "") : file).replaceAll("\\", "/")
  return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/") ? normalized : `/${normalized}`
}
const normalizeWatchedPath = (file: string) => file.replaceAll("\\", "/")
export type EmailDriverName = "cloudflare" | "log" | "posthog" | "resend" | "smtp"
/**
 * The path of a module, relative to the project root, that default-exports a driver factory. The factory receives
 * `email.options` with Env values resolved, and returns an `EmailDriver`.
 */
export type EmailDriverModulePath = `./${string}` | `../${string}`

interface GeneratedEmailDefinition {
  driver: EmailDriverName | EmailDriverModulePath
  handler: string
  name: "default"
  options: EnvRuntimeRegistry
}

/** Development outbox options. The outbox is active only in `vite dev`. */
export interface EmailOutboxOptions {
  /**
   * Number of messages to keep in memory. The oldest message is removed first. The value must be an integer from 1
   * to 1000.
   * @default 50
   */
  limit?: number
}

export interface EmailProviderOptions {
  /** A built-in driver, or the path of a driver module, for example `"./server/email-driver.ts"`. */
  driver: EmailDriverName | EmailDriverModulePath
  options?: EnvRuntimeConfigOptions
}

export interface EmailOptions extends EmailProviderOptions {
  /** Send through this provider only in `vite dev`. Replaces both driver and options and keeps the outbox. */
  development?: EmailProviderOptions
  /**
   * Development outbox. In `vite dev`, `email.send()` records each message. `false` disables the outbox, and then
   * `remote: true` is required. Build output never contains the outbox.
   * @default { limit: 50 }
   */
  outbox?: false | EmailOutboxOptions
  /**
   * `true` makes `vite dev` send each message through the provider, after the outbox records it. Without either delivery option, a dev
   * send stays in the outbox, returns an `outbox-<n>` id with `driver: "outbox"`, and makes no provider request.
   * Builds ignore `remote`.
   * @default false
   */
  remote?: boolean
}

export interface EmailVitePluginAPI {
  /** The variables of the provider options in `server/email.ts`. See `emailDeploymentEnv()`. */
  deploymentEnv: DeploymentEnvContribution
  getDefinition: () => GeneratedEmailDefinition | undefined
  prepareTypes: (options: { materialize?: boolean, projectRoot: string, serverDirs?: string[], vue?: EmailVueBuildOptions }) => Promise<Record<string, string>>
}

interface EmailNitroHost {
  hooks: { hook: (name: "build:before" | "compiled", callback: () => Promise<void>) => void }
  options: { devServer?: { runner?: string }, output: { serverDir: string } }
}

export type EmailVitePlugin = Plugin & {
  api: EmailVitePluginAPI
  nitro: { name: string, setup: (nitro: EmailNitroHost) => void }
  vitehub: NonNullable<ViteHubProviderImportContributor["vitehub"]> & ViteHubCliPluginMetadata & { operations: readonly OperationContributionEntry[] }
}

export function hubEmailOptionalPeerResolver(): Plugin & { api: { prepareTypes: (projectRoot: string) => Promise<void> } } {
  const prepareTypes = async (projectRoot: string) => {
    await rm(resolve(projectRoot, ".vitehub", "types", "email.d.ts"), { force: true })
    await rm(resolve(projectRoot, ".vitehub", "types", "email-templates.d.ts"), { force: true })
  }
  return {
    name: "@vite-hub/email/optional-peer-resolver",
    api: { prepareTypes },
    async configResolved(config) {
      if (viteHubGeneratedOwner(config) === "vitest" || config.plugins.some(plugin => plugin.name === EMAIL_VITE_PLUGIN_NAME)) return
      const projectRoot = resolveViteHubProjectRoot(config.root)
      await prepareTypes(projectRoot)
    },
  }
}

interface InternalEmailVitePluginOptions {
  databaseImport?: string
  hosting?: string
  importBase?: string
  runtimeEnvImport?: string
}

function isRuntimeEnvEntry(value: unknown): value is { default?: unknown, secret: boolean, source: Record<string, unknown> } {
  return isRecord(value) && isRecord(value.source) && (value.secret === true || value.secret === false)
}

function validateEmailRuntimeOptions(value: unknown, path: string): void {
  if (isRuntimeEnvEntry(value)) {
    if (value.source.kind === "provider") {
      throw emailErrorDiagnostics.EMAIL_SYNC_OPTION_REQUIRED({ path })
    }
    if (value.secret && value.default !== undefined) {
      throw emailErrorDiagnostics.EMAIL_SECRET_DEFAULT({ path })
    }
    return
  }
  if (!isRecord(value) || value.kind === "literal") return
  for (const [key, child] of Object.entries(value)) {
    validateEmailRuntimeOptions(child, `${path}.${key}`)
  }
}

function renderResolvedOptions(value: unknown, reference: string): string {
  if (isRuntimeEnvEntry(value)) return value.secret ? `${reference}?.unseal()` : reference
  if (!isRecord(value) || value.kind === "literal") return reference
  return `{ ${Object.entries(value).map(([key, child]) =>
    `[${JSON.stringify(key)}]: ${renderResolvedOptions(child, `${reference}[${JSON.stringify(key)}]`)}`
  ).join(", ")} }`
}

function isDriverModulePath(driver: unknown): driver is EmailDriverModulePath {
  return typeof driver === "string" && (driver.startsWith("./") || driver.startsWith("../"))
}

const driverModuleExtensions = ["", ".ts", ".mts", ".js", ".mjs"]
const moduleExtension = import.meta.url.endsWith(".ts") ? "ts" : "js"
const ownEmailFile = (relativePath: string) => fileURLToPath(new URL(`${relativePath}.${moduleExtension}`, import.meta.url))
const isErrnoCode = (error: unknown, ...codes: string[]) => isRecord(error) && typeof error.code === "string" && codes.includes(error.code)

async function resolveDriverModule(driver: EmailDriverModulePath, projectRoot: string): Promise<string> {
  const file = resolve(projectRoot, driver)
  for (const extension of driverModuleExtensions) {
    try {
      if ((await stat(`${file}${extension}`)).isFile()) return `${file}${extension}`
    }
    catch (error) {
      if (!isErrnoCode(error, "ENOENT")) throw error
    }
  }
  throw emailErrorDiagnostics.EMAIL_DRIVER_MODULE_NOT_FOUND({ driver, file })
}

async function assertNodemailerInstalled(entry: string): Promise<void> {
  for (let directory = dirname(entry); ; directory = dirname(directory)) {
    try {
      if ((await stat(resolve(directory, "node_modules", "nodemailer", "package.json"))).isFile()) return
    }
    catch (error) {
      if (!isErrnoCode(error, "ENOENT", "ENOTDIR")) throw error
    }
    if (dirname(directory) === directory) throw emailErrorDiagnostics.EMAIL_SMTP_NODEMAILER_MISSING()
  }
}

function relativeImport(from: string, to: string): string {
  const path = relative(dirname(from), to).replaceAll("\\", "/")
  return path.startsWith(".") ? path : `./${path}`
}

function resolveDriverImport(driver: string): string {
  if (driver !== "resend" && driver !== "posthog" && driver !== "smtp" && driver !== "cloudflare" && driver !== "log") {
    throw emailErrorDiagnostics.EMAIL_UNKNOWN_DRIVER({ driver: JSON.stringify(driver) ?? String(driver) })
  }
  return ownEmailFile(`./drivers/${driver}`)
}

function renderEmailTemplateModule(source: string, markdownImport = ownEmailFile("./markdown")): string {
  return [
    `import { renderEmailMarkdown } from ${JSON.stringify(markdownImport)}`,
    `const template = ${JSON.stringify(source)}`,
    "export default (data) => renderEmailMarkdown(template, { data })",
    "",
  ].join("\n")
}

function renderEmailPreviewModule(preview: { templates: ReadonlyArray<{ file: string, name: string }> }): string {
  const vueTemplates = preview.templates.filter(template => template.file.endsWith(".vue"))
  return [
    `export const emailPreview = ${JSON.stringify(preview)}`,
    ...(preview.templates.length
      ? [
          `const vueTemplates = {${vueTemplates.map(({ name }) => ` ${JSON.stringify(name)}: () => import(${JSON.stringify(`./templates/${emailTemplateFileName(name)}.mjs`)}),`).join("")} }`,
          "export const renderEmailTemplate = async (source, data, name) => Object.hasOwn(vueTemplates, name)",
          "  ? (await vueTemplates[name]()).default(data)",
          `  : (await import(${JSON.stringify(ownEmailFile("./markdown"))})).renderEmailMarkdown(source, { data })`,
        ]
      : ["export const renderEmailTemplate = undefined"]),
    "",
  ].join("\n")
}

interface ResolvedEmailOutboxOptions {
  limit: number
}

function resolveOutboxOptions(value: unknown): ResolvedEmailOutboxOptions | undefined {
  if (value === false) return
  if (value !== undefined && !isRecord(value)) {
    throw emailErrorDiagnostics.EMAIL_INVALID_OUTBOX({ problem: "type" })
  }
  const limit = value?.limit ?? 50
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw emailErrorDiagnostics.EMAIL_INVALID_OUTBOX({ problem: "limit" })
  }
  return { limit }
}

function resolveRemote(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value !== "boolean") throw emailErrorDiagnostics.EMAIL_INVALID_REMOTE()
  return value
}

function configuredDefinition(options: EmailProviderOptions, path: string) {
  const runtimeOptions = createRuntimeEnvRegistry(options.options, { path })
  validateEmailRuntimeOptions(runtimeOptions, path)
  return {
    definition: { driver: options.driver, name: "default" as const, options: runtimeOptions },
    driverSource: isDriverModulePath(options.driver) ? options.driver : resolveDriverImport(options.driver),
  }
}

function renderEmailDefinitionModule(
  definition: GeneratedEmailDefinition,
): string {
  return [
    `import definition from ${JSON.stringify(definition.handler)}`,
    "export { definition }",
    `export { emailPreview, outboxRuntimeId, renderEmailTemplate } from ${JSON.stringify(definition.handler)}`,
    "export default definition",
    "",
  ].join("\n")
}

interface GeneratedEmailOutbox extends ResolvedEmailOutboxOptions {
  import: string
  runtimeId: string
}

interface GeneratedEmailDev {
  outbox?: GeneratedEmailOutbox
  remote: boolean
}

function remoteNotice(driver: GeneratedEmailDefinition["driver"]): string {
  return `[vitehub] Email is remote: \`vite dev\` sends real email through ${driver}.`
}

function renderConfiguredEmailDefinitionModule(
  definition: GeneratedEmailDefinition,
  driverImport: string,
  runtimeEnvImport: string,
  previewImport: string,
  cloudflare: boolean,
  cloudflareEmail: boolean,
  dev?: GeneratedEmailDev,
  databaseImport?: string,
): string {
  const outbox = dev?.outbox
  const remote = dev?.remote === true
  const checkProvider = definition.driver !== "log" && (!outbox || remote)
  const checkOptions = isDriverModulePath(definition.driver) ? "resolveOptions()" : "createProviderDriver()"
  const reuseDriver = definition.driver === "smtp"
  const resolvedExpression = cloudflareEmail
    ? `{ ...${renderResolvedOptions(definition.options, "options")}, binding: vitehubEmailEnv.EMAIL }`
    : renderResolvedOptions(definition.options, "options")
  const remoteDriver = remote && definition.driver !== "log"
    ? [
        "let remoteNoticeShown = false",
        "const createRemoteDriver = () => {",
        `  if (!remoteNoticeShown) { remoteNoticeShown = true; console.warn(${JSON.stringify(remoteNotice(definition.driver))}) }`,
        "  return createProviderDriver()",
        "}",
      ]
    : []
  const devDriver = remoteDriver.length ? "createRemoteDriver" : "createProviderDriver"
  const providerDriverFactory = reuseDriver
    ? [
        "let cachedDriver",
        "let cachedOptions",
        "const sameOptions = (left, right) => {",
        "  if (!left || !right) return false",
        "  const keys = Object.keys(left)",
        "  if (keys.length !== Object.keys(right).length) return false",
        "  return keys.every(key => Object.hasOwn(right, key) && Object.is(left[key], right[key]))",
        "}",
        "const clearCachedDriver = () => {",
        "  const current = cachedDriver",
        "  cachedDriver = undefined",
        "  cachedOptions = undefined",
        "  current?.close?.()",
        "}",
        "const createProviderDriver = () => {",
        "  let options",
        "  try { options = resolveOptions() }",
        `  catch (cause) { clearCachedDriver(); throw Object.assign(new Error(String(cause?.message ?? cause), { cause }), { code: "NOT_CONFIGURED", driver: ${JSON.stringify(definition.driver)}, name: "EmailProviderError" }) }`,
        `  const resolved = ${resolvedExpression}`,
        "  if (cachedDriver && sameOptions(cachedOptions, resolved)) return cachedDriver",
        "  clearCachedDriver()",
        "  const next = createDriver(resolved)",
        "  cachedDriver = next",
        "  cachedOptions = resolved",
        "  return next",
        "}",
      ]
    : [
        "const createProviderDriver = () => {",
        "  let options",
        "  try { options = resolveOptions() }",
        `  catch (cause) { throw Object.assign(new Error(String(cause?.message ?? cause), { cause }), { code: "NOT_CONFIGURED", driver: ${JSON.stringify(definition.driver)}, name: "EmailProviderError" }) }`,
        `  return createDriver(${resolvedExpression})`,
        "}",
      ]
  return [
    `import createDriver from ${JSON.stringify(driverImport)}`,
    `import * as driverModule from ${JSON.stringify(driverImport)}`,
    `import { resolveServerEnv${cloudflare ? ", runWithCloudflareEnv" : ""} } from ${JSON.stringify(runtimeEnvImport)}`,
    ...(checkProvider ? [`import { getViteHubTestMode } from ${JSON.stringify(resolvePackageImport("@vite-hub/runtime/internal/test-mode"))}`] : []),
    `export { emailPreview, renderEmailTemplate } from ${JSON.stringify(previewImport)}`,
    ...(outbox ? [`import { createEmailDevOutboxDriver } from ${JSON.stringify(outbox.import)}`] : []),
    ...(cloudflare ? ["import { env as vitehubEmailEnv } from \"cloudflare:workers\""] : []),
    ...(databaseImport ? [`import { useDatabase, withIdempotency } from ${JSON.stringify(databaseImport)}`] : []),
    "",
    `const registry = JSON.parse(${JSON.stringify(JSON.stringify(definition.options))})`,
    `const resolveOptions = () => ${cloudflare ? "runWithCloudflareEnv(vitehubEmailEnv, () => resolveServerEnv(registry))" : "resolveServerEnv(registry)"}`,
    ...providerDriverFactory,
    ...remoteDriver,
    `globalThis[Symbol.for(${JSON.stringify(emailCaptureKey)})] = ${dev ? outbox !== undefined : JSON.stringify("build")}`,
    `export const outboxRuntimeId = ${JSON.stringify(outbox?.runtimeId ?? "disabled")}`,
    "export const definition = {",
    "  capabilities: Reflect.get(driverModule, \"capabilities\"),",
    ...(databaseImport ? ["  get idempotency() { try { useDatabase(); return withIdempotency } catch { return undefined } },"] : []),
    outbox
      ? `  driver: () => createEmailDevOutboxDriver({ deliver: ${remote}, driver: ${devDriver}, limit: ${outbox.limit}, provider: ${JSON.stringify(definition.driver)}, runtimeId: ${JSON.stringify(outbox.runtimeId)} }),`
      : `  driver: ${devDriver},`,
    checkProvider
      ? `  get canSend() { if (getViteHubTestMode()) return true; try { ${checkOptions}; return true } catch { return false } },`
      : `  canSend: ${definition.driver !== "log"},`,
    "}",
    "export default definition",
    "",
  ].join("\n")
}

function configureNitroCloudflareWorkers(config: Record<string, unknown>, email: boolean): boolean {
  const nitro = isRecord(config.nitro) ? config.nitro : {}
  const rollupConfig = isRecord(nitro.rollupConfig) ? nitro.rollupConfig : {}
  const cloudflare = isRecord(nitro.cloudflare) ? nitro.cloudflare : {}
  const wrangler = isRecord(cloudflare.wrangler) ? cloudflare.wrangler : {}
  const sendEmail = Array.isArray(wrangler.send_email) ? [...wrangler.send_email] : []
  const addsBinding = email && !sendEmail.some(binding => isRecord(binding) && binding.name === "EMAIL")
  if (addsBinding) sendEmail.push({ name: "EMAIL" })
  config.nitro = {
    ...nitro,
    cloudflare: {
      ...cloudflare,
      nodeCompat: true,
      wrangler: {
        ...wrangler,
        ...(sendEmail.length ? { send_email: sendEmail } : {}),
      },
    },
    rollupConfig: {
      ...rollupConfig,
      external: email
        ? mergeNitroExternal(mergeNitroExternal(rollupConfig.external, "cloudflare:workers"), "cloudflare:email")
        : mergeNitroExternal(rollupConfig.external, "cloudflare:workers"),
    },
  }
  return addsBinding
}

const sendEmailEntrySpecs = wranglerEntrySpecs.filter(spec => spec.path[0] === "send_email")

const emailTemplatePrefix = "#vitehub/emails/"

function emailTemplateName(id: string): string | undefined {
  if (!id.startsWith(emailTemplatePrefix)) return
  const name = id.slice(emailTemplatePrefix.length)
  const segments = name.split("/")
  if (!name || name.includes("\\") || name.includes("?") || name.includes("#") || /\.(?:md|vue)$/.test(name) || segments.some(segment => !segment || segment === "." || segment === ".." || segment.startsWith("_"))) {
    throw emailErrorDiagnostics.EMAIL_INVALID_TEMPLATE({ id })
  }
  return name
}

export function resolveEmailTemplateModulePath(root: string, id: string): string | undefined {
  const name = emailTemplateName(id)
  return name ? resolve(root, `${emailTemplateFileName(name)}.mjs`) : undefined
}

function exactIdPattern(id: string): RegExp {
  return new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)
}

function vueTemplateDataType(file: string): { required: true, type: string } {
  const component = `typeof import(${JSON.stringify(`../../${file.replaceAll("\\", "/")}`)}).default`
  return { required: true, type: `Omit<InstanceType<${component}>["$props"], keyof import("vue").AllowedComponentProps | keyof import("vue").VNodeProps>` }
}

interface EmailTemplateTypes {
  modules: string
  registry?: string
}

/**
 * The types of `.vitehub/types/email.d.ts` (`modules`) and `.vitehub/types/email-templates.d.ts` (`registry`). The
 * docs snippet gate uses it too.
 * @internal
 */
export async function renderEmailTemplateTypes(templates: Array<{ file: string, name: string, source: string }>, importBase: string): Promise<EmailTemplateTypes> {
  if (!templates.length) return { modules: "" }
  const typed = await Promise.all(templates.map(async (template) => {
    if (template.file.endsWith(".vue")) return { ...template, data: vueTemplateDataType(template.file), subject: false, vue: true }
    try {
      const { content, subject } = parseEmailMarkdown(template.source, template.file)
      const data = await inferMarkdownTemplateDataType(content, { indent: "      ", text: subject })
      await assertNoBindingsInCode(content)
      return { ...template, data, subject: subject !== undefined, vue: false }
    }
    catch (cause) {
      if (isRecord(cause) && cause.code === "EMAIL_TEMPLATE_FRONTMATTER_INVALID") throw cause
      throw emailErrorDiagnostics.EMAIL_TEMPLATE_SYNTAX_INVALID({ cause, file: template.file })
    }
  }))
  const modules = typed.map(({ data, name, subject, vue }) => [
    `declare module ${JSON.stringify(`${emailTemplatePrefix}${name}`)} {`,
    `  const render: (data${data.required ? "" : "?"}: ${data.type.replaceAll("\n      ", "\n  ")}) => Promise<{ ${subject ? "subject: string, " : vue ? "subject?: string, " : ""}html: string, text: string }>`,
    "  export default render",
    "}",
  ].join("\n")).join("\n\n") + "\n"
  const registry = [
    `import ${JSON.stringify(importBase)}`,
    "",
    `declare module ${JSON.stringify(importBase)} {`,
    "  interface EmailTemplateRegistry {",
    ...typed.map(({ data, name, subject }) => `    ${JSON.stringify(name)}: {\n      data: ${data.type}\n      subject: ${subject}\n    }`),
    "  }",
    "}",
    "",
  ].join("\n")
  return { modules, registry }
}

async function materializeEmailTemplates(templates: EmailTemplate[], outputRoot: string, rootDir: string, vue: EmailVueBuildOptions): Promise<string[]> {
  const stagingRoot = `${outputRoot}.staging`
  const backupRoot = `${outputRoot}.backup`
  await rm(stagingRoot, { force: true, recursive: true })
  await rm(backupRoot, { force: true, recursive: true })
  await mkdir(stagingRoot, { recursive: true })
  const vueTemplates = templates.filter(isVueEmailTemplate)
  const vueSources = await compileEmailVueTemplates(vueTemplates, stagingRoot, rootDir, vue)
  const markdownTemplates = templates.filter(template => !isVueEmailTemplate(template))
  if (markdownTemplates.length) {
    const markdownChunk = resolve(stagingRoot, "_markdown.mjs")
    await bundleEsmEntry(ownEmailFile("./markdown"), markdownChunk, { format: "esm", platform: "node", rootDir, tsconfig: false })
    await Promise.all(markdownTemplates.map(async ({ file, name }) => {
      const target = resolve(stagingRoot, `${emailTemplateFileName(name)}.mjs`)
      await writeFileIfChanged(target, renderEmailTemplateModule(await readFile(file, "utf8"), "./_markdown.mjs"))
    }))
  }
  let replaced = false
  try {
    await rename(outputRoot, backupRoot)
    replaced = true
  }
  catch (error) {
    if (!isErrnoCode(error, "ENOENT")) throw error
  }
  try {
    await rename(stagingRoot, outputRoot)
  }
  catch (error) {
    if (replaced) await rename(backupRoot, outputRoot)
    throw error
  }
  await rm(backupRoot, { force: true, recursive: true })
  return vueSources
}

export function hubEmail(options: EmailOptions): EmailVitePlugin {
  if (!options || typeof options !== "object") {
    throw emailErrorDiagnostics.EMAIL_UNKNOWN_DRIVER({ driver: "missing" })
  }
  const internalOptions = options as EmailOptions & InternalEmailVitePluginOptions
  const deployed = configuredDefinition(options, "email.options")
  let provider = deployed
  const outbox = resolveOutboxOptions(options.outbox)
  const remote = resolveRemote(options.remote)
  if (options.development && (remote || !outbox)) throw emailErrorDiagnostics.EMAIL_DEVELOPMENT_CONFLICT()
  const deliverInDev = remote || Boolean(options.development)
  const outboxRuntimeId = randomUUID()
  let command: "build" | "serve" | undefined
  const importBase = internalOptions.importBase ?? "@vite-hub/email"
  const runtimeEnvImport = internalOptions.runtimeEnvImport
    ?? resolvePackageImport("@vite-hub/env/internal/server")
  let cloudflare = false
  let vercel = false
  let addedEmailBinding = false
  let waitForNitroRunner = false
  let generateForNitro: (() => Promise<void>) | undefined
  let definition: GeneratedEmailDefinition | undefined
  let serverDirs: string[] | undefined
  let templatesRoots = [resolve(process.cwd(), "server", "emails")]
  let materializedRoot = resolve(process.cwd(), ".vitehub", "email", "templates")
  let projectRoot = process.cwd()
  let buildStarted = false
  let materialized = false
  let materializationRequested = false
  let hasVueTemplates = false
  let nuxtVue: EmailVueBuildOptions | undefined
  let viteVue: EmailVueBuildOptions | undefined
  let vitest = false
  let nuxtReplay = false
  let providerImportAliases: Promise<Record<string, string>> | undefined
  let watchFiles = new Set<string>()
  let stopWatching: (() => Promise<void>) | undefined
  const templateRoot = () => viteHubGeneratedCodeRoot(projectRoot, vitest ? "vitest" : "app")
  const previewRegistryPath = () => resolve(templateRoot(), "email", "preview.mjs")

  const updateTemplateRoots = (nextProjectRoot: string, nextServerDirs = serverDirs) => {
    const nextTemplatesRoots = (nextServerDirs ?? [resolve(nextProjectRoot, "server")]).map(directory => resolve(directory, "emails"))
    if (nextProjectRoot !== projectRoot || nextTemplatesRoots.join("\0") !== templatesRoots.join("\0")) materialized = false
    projectRoot = nextProjectRoot
    templatesRoots = nextTemplatesRoots
    materializedRoot = resolve(templateRoot(), "email", "templates")
  }

  const vueBuildOptions = (template?: EmailTemplate): EmailVueBuildOptions => {
    if (template && viteVue && !viteVue.pluginOptions && !nuxtVue) {
      throw emailErrorDiagnostics.EMAIL_VUE_PLUGIN_MISSING({ file: relative(projectRoot, template.file) })
    }
    return nuxtVue ?? viteVue ?? {}
  }

  const prepareTypes = async (options: { materialize?: boolean | "vue", projectRoot: string, serverDirs?: string[], vue?: EmailVueBuildOptions }) => {
    if (options.materialize === true) materializationRequested = true
    if (options.vue) nuxtVue = options.vue
    updateTemplateRoots(options.projectRoot, options.serverDirs)
    const templates = await discoverEmailTemplates(templatesRoots)
    const vueTemplate = templates.find(isVueEmailTemplate)
    hasVueTemplates = Boolean(vueTemplate)
    const files = templates.map(template => template.file)
    const names = templates.map(template => template.name)
    const preview = {
      roots: templatesRoots.map(root => relative(projectRoot, root)),
      templates: await Promise.all(templates.map(async template => ({
        file: relative(projectRoot, template.file),
        name: template.name,
        source: await readFile(template.file, "utf8"),
      }))),
    }
    if (!vitest) {
      const types = await renderEmailTemplateTypes(preview.templates, importBase)
      await writeFileIfChanged(resolve(options.projectRoot, ".vitehub", "types", "email.d.ts"), types.modules)
      const registryTypes = resolve(options.projectRoot, ".vitehub", "types", "email-templates.d.ts")
      if (types.registry) await writeFileIfChanged(registryTypes, types.registry)
      else await rm(registryTypes, { force: true })
    }
    const nextWatchFiles = new Set([...watchFiles, ...files])
    watchFiles = nextWatchFiles
    if (options.materialize === "vue" ? hasVueTemplates || materialized : (options.materialize ?? (hasVueTemplates && !materialized))) {
      const vueSources = await materializeEmailTemplates(templates, materializedRoot, options.projectRoot, vueBuildOptions(vueTemplate))
      watchFiles = new Set([...watchFiles, ...vueSources])
      materialized = true
    }
    await writeFileIfChanged(previewRegistryPath(), renderEmailPreviewModule(preview))
    return Object.fromEntries(names
      .toSorted((left, right) => right.length - left.length || left.localeCompare(right))
      .map(name => [name, resolveEmailTemplateModulePath(materializedRoot, `${emailTemplatePrefix}${name}`)!]))
  }
  const nitroModule: EmailVitePlugin["nitro"] = {
    name: "@vite-hub/email/cloudflare-binding",
    setup(nitro) {
      if (waitForNitroRunner) nitro.hooks.hook("build:before", async () => {
        cloudflare = (nitro.options.devServer?.runner || process.env.NITRO_DEV_RUNNER) === "miniflare"
        validateProviderHost()
        if (cloudflare) {
          const config = { nitro: nitro.options }
          if (configureNitroCloudflareWorkers(config, provider.definition.driver === "cloudflare")) addedEmailBinding = true
          Object.assign(nitro.options, config.nitro)
        }
        waitForNitroRunner = false
        await generateForNitro?.()
        generateForNitro = undefined
      })
      nitro.hooks.hook("compiled", async () => {
        if (addedEmailBinding) await collapseWranglerConfigFile(nitro.options.output.serverDir, { specs: sendEmailEntrySpecs })
      })
    },
  }
  const validateProviderHost = () => {
    const { driver } = provider.definition
    if (driver === "cloudflare" && !cloudflare && (command === "build" || deliverInDev)) {
      throw emailErrorDiagnostics.EMAIL_HOST_UNSUPPORTED({ driver })
    }
    if (driver === "smtp" && cloudflare) throw emailErrorDiagnostics.EMAIL_HOST_UNSUPPORTED({ driver })
  }

  return {
    name: EMAIL_VITE_PLUGIN_NAME,
    enforce: "pre",
    api: {
      deploymentEnv: () => emailDeploymentEnv(deployed.definition.options),
      getDefinition: () => definition,
      prepareTypes,
    },
    nitro: nitroModule,
    vitehub: {
      operations: [{ export: "emailOperations", load: async () => (await import(/* @vite-ignore */ `./operations.${moduleExtension}`)).emailOperations, module: operationsModule }],
      cli: async () => {
        const { createEmailCliContributor } = await import(/* @vite-ignore */ `./cli.${moduleExtension}`)
        return createEmailCliContributor({ templateRoots: () => templatesRoots, vue: vueBuildOptions })
      },
      providerOutput: {
        getImportAliases(): Promise<Record<string, string>> {
          providerImportAliases ??= prepareTypes({ materialize: !nuxtReplay && !materialized, projectRoot, serverDirs }).then(templates => ({
            ...(definition ? { [EMAIL_DEFINITION_ID]: definition.handler } : {}),
            ...Object.fromEntries(Object.entries(templates).map(([name, replacement]) => [`${emailTemplatePrefix}${name}`, replacement])),
          })).finally(() => {
            providerImportAliases = undefined
          })
          return providerImportAliases
        },
      },
    },
    async config(config, env) {
      command = env.command
      vitest = viteHubGeneratedOwner(config) === "vitest"
      nuxtReplay = Reflect.get(config, VITEHUB_NITRO_CONFIG_CONTEXT) === true
      await installStandaloneOperationRpc(config, env.command, operationsModule)
      serverDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS] ?? serverDirs
      const configRecord = config as Record<string, unknown>
      const development = command === "serve" && options.development
      provider = development ? configuredDefinition(development, "email.development.options") : deployed
      const configured = provider.definition
      const cloudflareEmail = configured.driver === "cloudflare"
      const hosting = development ? "node" : resolveHost({ hosting: internalOptions.hosting, nitro: configRecord.nitro })
      cloudflare = hosting === "cloudflare"
      vercel = hosting === "vercel"
      waitForNitroRunner = Boolean(development && hasNitroConfigContext(config))
      generateForNitro = undefined
      addedEmailBinding = false
      if (!waitForNitroRunner) validateProviderHost()
      contributeServerEnv(config, "email", emailServerEnv(configured.options, configured.driver))
      updateTemplateRoots(resolveEmailProjectRoot(config))
      if (cloudflare && configureNitroCloudflareWorkers(config as Record<string, unknown>, cloudflareEmail)) addedEmailBinding = true
      if (isRecord(configRecord.nitro)) {
        const modules = Array.isArray(configRecord.nitro.modules)
          ? configRecord.nitro.modules
          : configRecord.nitro.modules
            ? [configRecord.nitro.modules]
            : []
        if (!modules.some(module => module === nitroModule || (isRecord(module) && module.name === nitroModule.name))) {
          configRecord.nitro.modules = [...modules, nitroModule]
        }
      }
      const aliasGeneratedFiles = waitForNitroRunner || cloudflare || vercel
      const emailTemplatePaths = aliasGeneratedFiles
        ? await prepareTypes({ materialize: false, projectRoot, serverDirs })
        : {}
      return {
        ...(aliasGeneratedFiles
          ? { resolve: { alias: [
              { find: EMAIL_DEFINITION_ID, replacement: resolve(vitest ? templateRoot() : resolveViteHubGeneratedRoot(config), "email/definition.mjs") },
              ...Object.entries(emailTemplatePaths).map(([name, replacement]) => ({
                find: exactIdPattern(`${emailTemplatePrefix}${name}`),
                replacement,
              })),
            ] } }
          : {}),
        ssr: { noExternal: noExternalAddition(config.ssr?.noExternal) },
      }
    },
    async configResolved(config) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      updateTemplateRoots(resolveEmailProjectRoot(config))
      nuxtReplay = Reflect.get(config, VITEHUB_NITRO_CONFIG_CONTEXT) === true
      if (!nuxtReplay) viteVue = { alias: config.resolve?.alias, pluginOptions: hostVuePluginOptions(config.plugins ?? []) }
      const discovery = Reflect.get(config, "vitehubCliDiscovery") === true && Reflect.get(config, "vitehubNodeTest") !== true
      const { definition: configured, driverSource } = provider
      const smtp = configured.driver === "smtp"
      const generated = {
        ...configured,
        handler: resolve(vitest ? templateRoot() : resolveViteHubGeneratedRoot(config), "email/definition.mjs"),
      }
      definition = generated
      if (command === "serve" && !outbox && !remote && configured.driver !== "log") throw emailErrorDiagnostics.EMAIL_REMOTE_REQUIRED()
      await prepareTypes({ materialize: nuxtReplay || discovery ? false : materializationRequested || cloudflare || vercel ? !materialized : undefined, projectRoot, serverDirs })
      if (discovery) return
      const generate = async () => {
        const entry = generated.handler.replace(/\.mjs$/, ".entry.mjs")
        const dev = command === "serve"
          ? { outbox: outbox && { ...outbox, import: ownEmailFile("./runtime/outbox"), runtimeId: outboxRuntimeId }, remote: deliverInDev }
          : undefined
        const previewImport = `./${relative(dirname(entry), previewRegistryPath()).replaceAll("\\", "/")}`
        const appCompiledDriverImport = isDriverModulePath(driverSource)
          ? relativeImport(entry, await resolveDriverModule(driverSource, projectRoot))
          : undefined
        const driverImport = appCompiledDriverImport ?? driverSource
        if (smtp && (command === "build" || dev?.remote)) await assertNodemailerInstalled(entry)
        await writeFileIfChanged(entry, renderConfiguredEmailDefinitionModule(generated, driverImport, runtimeEnvImport, previewImport, cloudflare, cloudflare && configured.driver === "cloudflare", dev, internalOptions.databaseImport))
        try {
          await bundleEsmEntry(entry, generated.handler, {
            define: resolveViteHubBundleDefines(config),
            external: [previewImport, ...(appCompiledDriverImport ? [appCompiledDriverImport] : []), ...(smtp ? ["nodemailer"] : []), ...(internalOptions.databaseImport ? [internalOptions.databaseImport] : []), ...(cloudflare ? ["node:*", "cloudflare:workers"] : [])],
            format: "esm",
            minifyWhitespace: true,
            platform: cloudflare ? "neutral" : "node",
            rootDir: config.root,
            tsconfig: false,
          })
        }
        finally {
          await rm(entry, { force: true })
        }
      }
      if (waitForNitroRunner) generateForNitro = generate
      else await generate()
    },
    async buildStart() {
      await prepareTypes({ materialize: (materializationRequested || cloudflare || vercel || hasVueTemplates) && (buildStarted || !materialized), projectRoot, serverDirs })
      buildStarted = true
      for (const templatesRoot of templatesRoots) this.addWatchFile(templatesRoot)
      for (const file of watchFiles) this.addWatchFile(file)
    },
    async closeBundle() {
      disposeEmailOutbox(outboxRuntimeId)
      await stopWatching?.()
    },
    configureServer(server) {
      publishStandaloneOperationServer(server)
      server.watcher.add(templatesRoots)
      server.watcher.add([...watchFiles])
      let refreshPending = false
      let refreshPromise: Promise<void> | undefined
      let closed = false
      const refresh = async () => {
        let refreshed = false
        do {
          refreshPending = false
          try {
            await prepareTypes({ materialize: materializationRequested || cloudflare || vercel ? true : "vue", projectRoot, serverDirs })
            refreshed = true
          }
          catch (error) {
            refreshed = false
            const cause = emailErrorDiagnostics.EMAIL_TEMPLATE_SYNTAX_INVALID.is(error) ? error.cause : undefined
            server.config.logger.error(cause === undefined ? String(error) : `${String(error)}\n${formatRuntimeDiagnosticError(cause)}`)
          }
          finally {
            if (!closed) server.watcher.add([...watchFiles])
          }
        } while (refreshPending)
        if (refreshed && !closed) {
          for (const module of server.moduleGraph.idToModuleMap.values()) {
            if (module.id) {
              const modulePath = module.id.split("?", 1)[0]
              const queriedSource = normalizeTemplateModulePath(module.id)
              if (modulePath === previewRegistryPath() || isPathInside(materializedRoot, modulePath) || watchFiles.has(queriedSource) || watchFiles.has(modulePath) || [...watchFiles].some(file => normalizeWatchedPath(file) === normalizeWatchedPath(queriedSource) || normalizeWatchedPath(file) === normalizeWatchedPath(modulePath))) {
                server.moduleGraph.invalidateModule(module)
              }
            }
          }
          server.ws.send({ type: "full-reload" })
        }
      }
      const refreshForFile = (file: string) => {
        if (closed) return
        if (!templatesRoots.some(root => isPathInside(root, file)) && !watchFiles.has(file)) return
        refreshPending = true
        refreshPromise ??= refresh().finally(() => {
          refreshPromise = undefined
        })
      }
      server.watcher.on("add", refreshForFile)
      server.watcher.on("change", refreshForFile)
      server.watcher.on("unlink", refreshForFile)
      stopWatching = async () => {
        closed = true
        server.watcher.off("add", refreshForFile)
        server.watcher.off("change", refreshForFile)
        server.watcher.off("unlink", refreshForFile)
        await refreshPromise
      }
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return {
        resolve: { noExternal: noExternalAddition(config.resolve?.noExternal) },
      }
    },
    resolveId: {
      filter: { id: EMAIL_RESOLVE_ID_PATTERN },
      handler(id) {
        if (id === EMAIL_DEFINITION_ID) return resolvedEmailDefinitionId
        const name = emailTemplateName(id)
        if (name) return (async () => {
          for (const templatesRoot of templatesRoots) {
            for (const extension of [".md", ".vue"]) {
              const file = resolve(templatesRoot, `${name}${extension}`)
              try {
                if (!(await stat(file)).isFile()) continue
                return extension === ".vue" ? resolveEmailTemplateModulePath(materializedRoot, id) : `/@fs/${file}?email-template`
              }
              catch (error) {
                if (!isErrnoCode(error, "ENOENT")) throw error
              }
            }
          }
        })()
      },
    },
    load: {
      filter: { id: EMAIL_LOAD_ID_PATTERN },
      handler(id) {
        if (id === resolvedEmailDefinitionId && definition) {
          return renderEmailDefinitionModule(definition)
        }
        if (id.endsWith("?email-template")) {
          const file = normalizeTemplateModulePath(id)
          if (![...watchFiles].some(watched => normalizeWatchedPath(watched) === normalizeWatchedPath(file))) return
          return readFile(file, "utf8").then(renderEmailTemplateModule)
        }
      },
    },
  }
}
