import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import process from "node:process"

import { editViteHubConfig, insertViteHubConfig, locateViteHubConfig } from "@vite-hub/internal/config-edit"
import { featureIds } from "@vite-hub/internal/features"
import { basename, dirname, join, resolve } from "pathe"
import { minVersion, satisfies, subset, validRange } from "semver"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { interactiveTerminal } from "../interactive.ts"
import { flattenOptions, mergeValue, planSetupAdd, readAddArgs, setupDiff, shellQuote } from "./add.ts"
import { isSetupFailure, setupExitCodes, type SetupFailure, setupFailure, writeSetupError, writeSetupJson } from "./envelope.ts"
import { defaultFromDir, type FromProject, readFromProject, writeFromProject } from "./init-from.ts"
import { gigetPackage, initTemplateInfo, initTemplates, isCompleteTemplate, templatePnpmWorkspace, templateSource, templateVersion } from "./init-template.ts"
import { askOption, pickableFeatures, terminalPrompts } from "./init-wizard.ts"
import { declinedBuilds, installPackages, planPnpmBuilds, writePnpmBuilds } from "./install.ts"
import { gitignoreWith, ignoredFolders } from "./link.ts"
import { declaresNuxt5, detectPackageManager, nuxtReleases, nuxtServerDirs, pnpmWorkspaceFile, readSetupProject } from "./project.ts"
import { deriveSetupStack, setupStackLabels } from "./stack.ts"
import { installCommand, setupStatus } from "./status.ts"

import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { JsonValue } from "@vite-hub/internal/config-edit"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { FeatureId } from "@vite-hub/internal/features"
import type { SetupAddArgs, SetupChange, SetupOptions, SetupRerun } from "./add.ts"
import type { SetupMissing } from "./envelope.ts"
import type { InitTemplate, SetupInitTemplatePlan } from "./init-template.ts"
import type { InitPrompts } from "./init-wizard.ts"
import type { PnpmBuildsChange } from "./install.ts"
import type { SetupPackageManager, SetupProject } from "./project.ts"
import type { SetupStack } from "./stack.ts"
import type { SetupStatus } from "./status.ts"
import { isRecord } from "@vite-hub/internal/object"

const usage = `vitehub init <dir> --host <host> --features <id,id,...> [--option <feature.key=value>]... [--framework vite|nuxt] [--nuxt-nightly] [--pm pnpm|npm|yarn|bun] [--no-install] [--dry-run] --yes [--json]
       vitehub init <dir> --template ${initTemplates.join("|")} [--pm pnpm|npm|yarn|bun] [--no-install] [--dry-run] --yes [--json]
       vitehub init <dir> --from <url|file.zip> [--pm pnpm|npm|yarn|bun] [--no-install] [--dry-run] --yes [--json]`

const initCommandPrefix = "pnpm dlx vite-hub init"

const initHosts = ["cloudflare", "vercel", "netlify", "deno", "node"] as const satisfies readonly ViteHubHost[]
type InitHost = typeof initHosts[number]
type InitFramework = "vite" | "nuxt"
const frameworks: readonly InitFramework[] = ["vite", "nuxt"]
const packageManagers: readonly SetupPackageManager[] = ["pnpm", "npm", "yarn", "bun"]

/**
 * The packages of a new scaffolded app. The Nitro version matches the
 * server integration of ViteHub. A new Nuxt app is Nuxt 4.7, so it also gets `nuxtNitroPackage`. Nuxt 5 supplies Nitro 3. The
 * scaffold imports H3 from `vite-hub/server`. Valibot validates request bodies in the docs' route examples.
 */
export const initPackages: Readonly<Record<InitFramework, { prod: readonly string[], dev: readonly string[] }>> = {
  nuxt: { dev: [], prod: ["vite-hub", "valibot"] },
  vite: { dev: ["vite@^8", "typescript@^6", "@types/node@^24"], prod: ["vite-hub", "nitro@3.0.261103-rc", "valibot"] },
}

const nuxtNitroRange = "^3.0.261103-rc"
export const nuxtNitroPackage = `nitro@${nuxtNitroRange}`
const nuxt47ViteHub = "vite-hub@>=0.5.1 <1"

/** The pinned Nuxt CLI that creates a new Nuxt app. */
export const nuxiPackage = "nuxi@3.37.0"

const nuxtTemplate = "gh:nuxt/starter#d4367031fe43d93d4e2a339f73b519ec35e78b38"

export interface SetupInitArgs {
  dir?: string
  host?: InitHost
  /** `undefined` when `--features` is absent. */
  features?: FeatureId[]
  /** Raw `--option` values, such as `email.driver=resend`. */
  options: string[]
  framework?: InitFramework
  /** Start from a ViteHub template instead of an empty app. It sets the framework, the host config, and the features. */
  template?: InitTemplate
  /** Start from a playground page URL, a project manifest URL, or a local `.zip` that holds the files of a browser demo. */
  from?: string
  /** A new Nuxt app gets the Nuxt 5 nightly instead of Nuxt 4.7. An existing app keeps its Nuxt version. */
  nuxtNightly: boolean
  pm?: SetupPackageManager
  install: boolean
  dryRun: boolean
  yes: boolean
  json: boolean
  help: boolean
}

export interface SetupInitPlan {
  /** `planned` for a dry run or a plan that waits for `--yes`, `applied` when done, `unchanged` when there is nothing to do. */
  status: "planned" | "applied" | "unchanged"
  root: string
  /** `create` for a new app, `adopt` for an existing Vite or Nuxt app. */
  mode: "create" | "adopt"
  framework: InitFramework
  host: InitHost
  packageManager: SetupPackageManager
  features: readonly FeatureId[]
  implied: readonly FeatureId[]
  /** The Nuxt CLI command that creates a new Nuxt app before ViteHub adopts it. */
  scaffold?: { command: string }
  changes: readonly SetupChange[]
  install: { packages: readonly string[], devPackages: readonly string[], command?: string }
  stack: SetupStack
  nextSteps: readonly string[]
}

function invalid(message: string): Error {
  return cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${message} Usage: ${usage}` })
}

function oneOf<T extends string>(flag: string, value: string, choices: readonly T[]): T {
  const found = choices.find(choice => choice === value)
  if (!found) throw invalid(`${flag} must be one of ${choices.join(", ")}, not ${JSON.stringify(value)}.`)
  return found
}

/** Reads the arguments. Throws `CLI_R0003` for an unknown flag or value. */
export function readInitArgs(args: readonly string[]): SetupInitArgs {
  const parsed: SetupInitArgs = { dryRun: false, help: false, install: true, json: false, nuxtNightly: false, options: [], yes: false }
  let features: string | undefined
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined]
    const value = (): string => {
      const next = inline ?? args[++index]
      if (next === undefined || (inline === undefined && next.startsWith("--"))) throw invalid(`${flag} needs a value.`)
      return next
    }
    if (flag === "--json") parsed.json = true
    else if (flag === "--dry-run") parsed.dryRun = true
    else if (flag === "--yes" || flag === "-y") parsed.yes = true
    else if (flag === "--no-install") parsed.install = false
    else if (flag === "--nuxt-nightly") parsed.nuxtNightly = true
    else if (flag === "-h" || flag === "--help") parsed.help = true
    else if (flag === "--host") parsed.host = oneOf("--host", value(), initHosts)
    else if (flag === "--features") features = value()
    else if (flag === "--option") parsed.options.push(value())
    else if (flag === "--framework") parsed.framework = oneOf("--framework", value(), frameworks)
    else if (flag === "--pm") parsed.pm = oneOf("--pm", value(), packageManagers)
    else if (flag === "--from") parsed.from = value()
    else if (flag === "--template") parsed.template = oneOf("--template", value(), initTemplates)
    else if (arg.startsWith("-")) throw invalid(`Unknown argument ${JSON.stringify(arg)}.`)
    else if (parsed.dir === undefined) parsed.dir = arg
    else throw invalid(`Pass one folder, not ${JSON.stringify(parsed.dir)} and ${JSON.stringify(arg)}.`)
  }
  if (parsed.from !== undefined && (parsed.template || parsed.framework || parsed.host || features !== undefined || parsed.options.length || parsed.nuxtNightly)) {
    throw invalid("--from cannot be used with --template, --framework, --host, --features, --option, or --nuxt-nightly. The project sets them.")
  }
  if (parsed.template && (parsed.framework || parsed.host || features !== undefined || parsed.options.length || parsed.nuxtNightly)) {
    throw invalid("--template cannot be used with --framework, --host, --features, --option, or --nuxt-nightly. The template sets them.")
  }
  if (features !== undefined) parsed.features = readAddArgs(features.split(",").map(item => item.trim()).filter(Boolean)).features
  if (parsed.nuxtNightly && parsed.framework === "vite") throw invalid("--nuxt-nightly needs --framework nuxt.")
  if (parsed.nuxtNightly) parsed.framework = "nuxt"
  return parsed
}

function addArgsOf(args: SetupInitArgs & { features: FeatureId[] }): SetupAddArgs {
  return { ...readAddArgs([...args.features, ...args.options.flatMap(option => ["--option", option])]), install: true, yes: true }
}

interface InitCommandParts {
  dir: string
  host?: InitHost
  features?: readonly FeatureId[]
  options?: readonly string[]
  framework?: InitFramework
  nuxtNightly?: boolean
  pm?: SetupPackageManager
}

function initCommand(parts: InitCommandParts, extra: readonly string[]): string {
  const options = parts.options ?? []
  return [
    initCommandPrefix,
    shellQuote(parts.dir),
    "--host",
    shellQuote(parts.host ?? "<host>"),
    "--features",
    shellQuote(parts.features?.join(",") ?? "<id,id,...>"),
    ...options.flatMap(option => ["--option", shellQuote(option)]),
    ...(parts.framework === "nuxt" ? ["--framework", "nuxt"] : []),
    ...(parts.nuxtNightly ? ["--nuxt-nightly"] : []),
    ...(parts.pm && parts.pm !== "pnpm" ? ["--pm", parts.pm] : []),
    ...extra,
  ].join(" ")
}

function rerunInit(args: SetupInitArgs, parts: InitCommandParts): string {
  return initCommand(parts, [
    ...(args.install ? [] : ["--no-install"]),
    "--yes",
    ...(args.json ? ["--json"] : []),
  ])
}

function packageNameOf(root: string): string {
  return basename(root).trim().toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "") || "vitehub-app"
}

function appGitignore(host: InitHost): string[] {
  return ["node_modules", ".output", ...ignoredFolders(host), ".env*", "!.env.example"]
}

function viteAppFiles(name: string, host: InitHost): Record<string, string> {
  return {
    ".gitignore": [...appGitignore(host), ""].join("\n"),
    "package.json": `${JSON.stringify({
      name,
      private: true,
      type: "module",
      scripts: { dev: "vite --port 3000 --strictPort", build: "vite build", start: "node .output/server/index.mjs" },
    }, null, 2)}\n`,
    "server/api/health.get.ts": "import { defineEventHandler } from \"vite-hub/server\"\n\nexport default defineEventHandler(() => ({ ok: true }))\n",
    "tsconfig.json": `{
  "extends": ["vite-hub/tsconfig"],
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["server/**/*.ts", "vite.config.ts"]
}
`,
    "vite.config.ts": `import { defineConfig } from "vite"\nimport { vitehub } from "vite-hub"\n\nexport default defineConfig({\n  plugins: [vitehub({ host: "${host}" })],\n})\n`,
  }
}

function nuxtAppFiles(name: string, host: InitHost): Record<string, string> {
  return {
    "nuxt.config.ts": `import viteHubNuxt from "vite-hub/nuxt"\n\nexport default defineNuxtConfig({\n  modules: [\n    [viteHubNuxt, { host: "${host}" }],\n  ],\n})\n`,
    "package.json": `${JSON.stringify({ name, private: true, type: "module" }, null, 2)}\n`,
  }
}

function packageName(spec: string): string {
  const at = spec.indexOf("@", 1)
  return at === -1 ? spec : spec.slice(0, at)
}

function dlx(packageManager: SetupPackageManager, spec: string, args: readonly string[]): [string, string[]] {
  if (packageManager === "npm" || packageManager === "yarn") return ["npx", ["--yes", spec, ...args]]
  if (packageManager === "bun") return ["bunx", [spec, ...args]]
  return [packageManager, ["dlx", spec, ...args]]
}

function runScript(packageManager: SetupPackageManager, script: string): string {
  return packageManager === "npm" || packageManager === "bun" ? `${packageManager} run ${script}` : `${packageManager} ${script}`
}

type DirState = { kind: "create", exists: boolean } | { kind: "adopt", project: SetupProject }

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code
}

async function readDir(root: string, env: NodeJS.ProcessEnv): Promise<DirState> {
  const entries = await readdir(root).catch((error: unknown) => {
    if (!hasErrorCode(error, "ENOENT")) throw error
  })
  if (!entries) return { exists: false, kind: "create" }
  if (entries.every(entry => entry === ".git")) return { exists: true, kind: "create" }
  const project = await readSetupProject(root, env).catch(() => undefined)
  if (!project || project.framework === "none") throw setupFailure(cliErrorDiagnostics.SETUP_INIT_DIR_NOT_EMPTY({ dir: root }), setupExitCodes.conflict)
  return { kind: "adopt", project }
}

function lockedHost(project: SetupProject, env: NodeJS.ProcessEnv): ViteHubHost | "unknown" | undefined {
  if (!project.config?.ok) return
  const status = setupStatus(project, env)
  if (status.features.some(feature => feature.id !== "env" && feature.enabled !== "off")) return status.host.name
}

interface InitInputs extends SetupInitArgs {
  dir: string
  host: InitHost
  features: FeatureId[]
}

interface TemplateInputs extends SetupInitArgs {
  dir: string
  template: InitTemplate
}

interface FromInputs extends SetupInitArgs {
  dir: string
  from: string
}

function isFromInputs(inputs: InitInputs | TemplateInputs | FromInputs): inputs is FromInputs {
  return inputs.from !== undefined
}

function isTemplateInputs(inputs: InitInputs | TemplateInputs | FromInputs): inputs is TemplateInputs {
  return inputs.template !== undefined
}

interface InitPlanned {
  plan: Omit<SetupInitPlan, "stack">
  stackProject: SetupProject
  writes: { path: string, before?: string, after: string }[]
  install: { prod: string[], dev: string[] }
  scaffold?: [string, string[]]
  workspace?: PnpmBuildsChange
  rerun: string
}

function changeOf(path: string, before: string | undefined, after: string): SetupChange {
  return before === undefined
    ? { after, diff: setupDiff(path, "", after), kind: "create", path }
    : { after, before, diff: setupDiff(path, before, after), kind: "patch", path }
}

async function readOptional(file: string): Promise<string | undefined> {
  return existsSync(file) ? await readFile(file, "utf8") : undefined
}

function manualConfig(file: string, reason: string, host: InitHost, framework: InitFramework): SetupFailure {
  const snippet = framework === "nuxt" ? `[viteHubNuxt, { host: "${host}" }],` : `vitehub({ host: "${host}" }),`
  return setupFailure(cliErrorDiagnostics.SETUP_CONFIG_MANUAL({ file, reason, snippet }), setupExitCodes.conflict, { data: { snippet } })
}

function adoptConfig(project: SetupProject, host: InitHost, framework: InitFramework): { file: string, before?: string, after: string } {
  const file = project.configFile ?? (framework === "nuxt" ? "nuxt.config.ts" : "vite.config.ts")
  const config = project.config
  if (config && !config.ok && config.reason !== "no-vitehub") throw manualConfig(file, config.reason, host, framework)
  if (!project.configFile) {
    const name = packageNameOf(project.root)
    const files = framework === "nuxt" ? nuxtAppFiles(name, host) : viteAppFiles(name, host)
    return { after: files[file]!, file }
  }
  const before = project.configSource
  if (before === undefined) throw manualConfig(file, "no-vitehub", host, framework)
  if (!config?.ok) {
    if (config?.reason !== "no-vitehub") throw manualConfig(file, config?.reason ?? "no-vitehub", host, framework)
    const inserted = insertViteHubConfig(file, before, { host })
    if (!inserted.ok) throw manualConfig(file, inserted.reason, host, framework)
    return { after: inserted.code, before, file }
  }
  const configuredHost = config.site.keys.host
  if (configuredHost?.kind === "literal" && configuredHost.value === host) return { after: before, before, file }
  const edited = editViteHubConfig(file, before, [{ key: "host", op: "set", value: host }])
  if (!edited.ok) throw manualConfig(file, edited.reason, host, framework)
  return { after: edited.code, before, file }
}

async function planInit(args: InitInputs, root: string, state: DirState, context: Pick<ViteHubCliContext, "env" | "rootDir">): Promise<InitPlanned> {
  const name = packageNameOf(root)
  const found = state.kind === "adopt" ? state.project.framework : undefined
  const framework: InitFramework = args.framework ?? (found === "nuxt" ? "nuxt" : "vite")
  if (found && found !== framework) throw setupFailure(cliErrorDiagnostics.SETUP_INIT_FRAMEWORK_MISMATCH({ dir: root, found, framework }), setupExitCodes.conflict)
  const nuxt = framework !== "nuxt" ? undefined : state.kind === "adopt" ? state.project.nuxt : args.nuxtNightly ? "npm:nuxt-nightly@5x" : "^4.7.0"
  const nuxtNeedsNitro = framework === "nuxt" && (state.kind === "adopt" ? (await checkNuxtVersion(root)).needsNitro : !args.nuxtNightly)
  const allowsNuxt4 = framework === "nuxt" && !declaresNuxt5(nuxt)
  const detected = state.kind === "adopt" ? state.project : detectPackageManager(root, undefined, context.env)
  const packageManager = args.pm ?? (detected.packageManagerSource === "default" ? "pnpm" : detected.packageManager)

  const base = new Map<string, { before?: string, after: string }>()
  let configFile: string
  if (state.kind === "create") {
    const files = framework === "vite" ? viteAppFiles(name, args.host) : nuxtAppFiles(name, args.host)
    for (const [path, after] of Object.entries(files)) base.set(path, { after })
    configFile = framework === "vite" ? "vite.config.ts" : "nuxt.config.ts"
  }
  else {
    const currentHost = lockedHost(state.project, context.env)
    if (currentHost && currentHost !== args.host) {
      throw setupFailure(cliErrorDiagnostics.SETUP_INIT_HOST_MIGRATION({ host: args.host }), setupExitCodes.conflict)
    }
    const config = adoptConfig(state.project, args.host, framework)
    base.set(config.file, config)
    configFile = config.file
  }
  const manifestText = base.get("package.json")?.after ?? await readOptional(join(root, "package.json"))
  const manifest: unknown = manifestText ? JSON.parse(manifestText) : {}
  const dependencies = (key: string): Record<string, unknown> => {
    const value = manifest && typeof manifest === "object" ? Reflect.get(manifest, key) : undefined
    return value && typeof value === "object" ? value : {}
  }
  const declared = (name: string, dev: boolean) => Object.hasOwn(dependencies("dependencies"), name) || (dev && Object.hasOwn(dependencies("devDependencies"), name))
  const basePackages = initPackages[framework]
  const install = {
    dev: basePackages.dev.filter(spec => !declared(packageName(spec), true)),
    prod: basePackages.prod.filter(spec => !declared(packageName(spec), false)).map(spec => allowsNuxt4 && spec === "vite-hub" ? nuxt47ViteHub : spec),
  }
  if (nuxtNeedsNitro) install.prod.push(nuxtNitroPackage)
  const willInstall = new Set([...install.prod, ...install.dev].map(packageName))

  const configSource = base.get(configFile)!.after
  const config = locateViteHubConfig(configFile, configSource)
  const planned: SetupProject = {
    config,
    configFile,
    configSource,
    declared: (name, dev) => declared(name, dev) || willInstall.has(name),
    framework,
    installed: state.kind === "adopt" ? state.project.installed : () => false,
    ...(nuxt === undefined ? {} : { nuxt }),
    packageManager,
    packageManagerSource: args.pm ? "manifest" : detected.packageManagerSource,
    root,
    serverDirs: state.kind === "adopt" && framework === "nuxt" ? await nuxtServerDirs(root, config, context.env) : [join(root, "server")],
  }
  const addArgs = addArgsOf(args)
  const parts = (extra: SetupOptions = {}, extraFeatures: readonly FeatureId[] = []): InitCommandParts => {
    const optionIds = [...new Set([...Object.keys(addArgs.options), ...Object.keys(extra)])].filter((id): id is FeatureId => featureIds.some(item => item === id))
    const options: SetupOptions = {}
    for (const id of optionIds) {
      const merged = mergeValue(addArgs.options[id], extra[id])
      if (isRecord(merged)) options[id] = { ...merged }
    }
    return {
      dir: args.dir,
      features: [...args.features, ...extraFeatures.filter(id => !args.features.includes(id))],
      framework,
      host: args.host,
      nuxtNightly: args.nuxtNightly,
      options: Object.entries(options).flatMap(([id, value]) => value ? flattenOptions(id, value) : []),
      pm: packageManager,
    }
  }
  const rerun: SetupRerun = (_args, extra, extraFeatures) => rerunInit(args, parts(extra, extraFeatures))
  const added = await planSetupAdd(planned, addArgs, context.env, rerun)
  for (const name of added.install.prod) if (!install.prod.includes(name)) install.prod.push(name)
  for (const name of added.install.dev) if (!install.dev.includes(name)) install.dev.push(name)
  for (const file of added.files) base.set(file.path, { after: file.content })
  for (const patch of added.configFiles) base.set(patch.path, { ...base.get(patch.path), after: patch.after })

  if (state.kind === "adopt") {
    const gitignore = await readOptional(join(root, ".gitignore"))
    base.set(".gitignore", { ...(gitignore === undefined ? {} : { before: gitignore }), after: gitignoreWith(gitignore ?? "", appGitignore(args.host)) ?? gitignore ?? "" })
  }

  const scaffolded = state.kind === "create" && framework === "nuxt"
  const ordered = [...base.entries()]
    .filter(([path]) => !scaffolded || !Object.hasOwn(nuxtAppFiles(name, args.host), path))
    .sort(([left], [right]) => Number(left === configFile) - Number(right === configFile))
  const writes = ordered.filter(([, file]) => file.before !== file.after).map(([path, file]) => ({ path, ...file }))
  const command = installCommand(packageManager, install.prod, install.dev)
  const workspace = command ? planPnpmBuilds(planned, declinedBuilds(planned, args.host, added.enabled)) : undefined
  const scaffold = scaffolded
    ? dlx(packageManager, nuxiPackage, ["init", basename(root), "--template", nuxtTemplate, ...(args.nuxtNightly ? ["--nightly", "5x"] : []), "--packageManager", packageManager, "--no-install", "--no-gitInit", "--no-modules", ...(state.exists ? ["--force"] : [])])
    : undefined

  const nextSteps = [
    ...(root === resolve(context.rootDir) ? [] : [`cd ${shellQuote(args.dir)}`]),
    ...(command && !args.install ? [`Install the packages: ${command}`] : []),
    `Start the dev server: ${runScript(packageManager, "dev")}`,
    ...added.plan.nextSteps,
  ]
  const finalConfig = base.get(configFile)!.after
  const stackProject: SetupProject = {
    ...planned,
    config: locateViteHubConfig(configFile, finalConfig),
    configSource: finalConfig,
    packageManager: args.install && (command || scaffold) ? packageManager : detected.packageManager,
  }
  const plan: InitPlanned["plan"] = {
    changes: [...(workspace ? [changeOf(workspace.path, workspace.before, workspace.after)] : []), ...writes.map(write => changeOf(write.path, write.before, write.after))],
    features: added.plan.features,
    framework,
    host: args.host,
    implied: added.plan.implied,
    install: { devPackages: install.dev, packages: install.prod, ...(command ? { command } : {}) },
    mode: state.kind,
    nextSteps,
    packageManager,
    root,
    ...(scaffold ? { scaffold: { command: [scaffold[0], ...scaffold[1]].join(" ") } } : {}),
    status: writes.length || workspace || scaffold || (command && args.install) ? "planned" : "unchanged",
  }
  return { install, plan, rerun: rerunInit(args, parts()), stackProject, writes, ...(scaffold ? { scaffold } : {}), ...(workspace ? { workspace } : {}) }
}

export function setupStack(project: SetupProject, status: SetupStatus): Promise<SetupStack> {
  return deriveSetupStack(project, status, async (args) => {
    const inputs = await readInputs(readInitArgs(args))
    if (isTemplateInputs(inputs) || isFromInputs(inputs)) return
    const rootDir = dirname(project.root)
    await planInit(inputs, resolve(rootDir, inputs.dir), { exists: false, kind: "create" }, { env: {}, rootDir })
  })
}

async function applyInit(planned: InitPlanned, install: boolean, context: ViteHubCliContext, scaffolded = false): Promise<void> {
  const { plan } = planned
  const runInstall = async () => {
    if (!install) return
    for (const [packages, dev] of [[planned.install.prod, false], [planned.install.dev, true]] as const) {
      if (packages.length) await installPackages(context, plan.packageManager, packages, dev, { filesWritten: scaffolded || plan.mode === "create", root: plan.root })
    }
  }
  if (planned.workspace) await writePnpmBuilds(planned.workspace)
  if (plan.mode === "adopt") await runInstall()
  for (const write of planned.writes) {
    const file = join(plan.root, write.path)
    await mkdir(dirname(file), { recursive: true })
    if (write.before === undefined) {
      try {
        await writeFile(file, write.after, { flag: "wx" })
      }
      catch {
        throw setupFailure(cliErrorDiagnostics.SETUP_FILE_EXISTS({ file: write.path }), setupExitCodes.conflict)
      }
      continue
    }
    if (await readFile(file, "utf8") !== write.before) throw setupFailure(cliErrorDiagnostics.SETUP_STALE_PLAN({ file: write.path }), setupExitCodes.stalePlan)
    await writeFile(file, write.after)
  }
  if (plan.mode === "create") await runInstall()
}

async function scaffoldNuxt(planned: InitPlanned, context: ViteHubCliContext): Promise<void> {
  const [command, commandArgs] = planned.scaffold!
  await mkdir(dirname(planned.plan.root), { recursive: true })
  const result = await context.spawn(command, commandArgs, { cwd: dirname(planned.plan.root), env: context.env, stdout: "stderr" })
  if (result.exitCode !== 0) {
    throw setupFailure(cliErrorDiagnostics.SETUP_INSTALL_FAILED({ command: [command, ...commandArgs].join(" "), exitCode: result.exitCode ?? result.signal, filesWritten: "possible" }), setupExitCodes.error)
  }
  await checkNuxtVersion(planned.plan.root, true)
}

async function checkNuxtVersion(root: string, scaffolded = false): Promise<{ needsNitro: boolean }> {
  const manifest: JsonValue = JSON.parse(await readFile(join(root, "package.json"), "utf8"))
  const dependencies = isRecord(manifest) && isRecord(manifest.dependencies) ? manifest.dependencies : {}
  const devDependencies = isRecord(manifest) && isRecord(manifest.devDependencies) ? manifest.devDependencies : {}
  const releases = nuxtReleases(dependencies.nuxt ?? devDependencies.nuxt)
  if (!releases || !subset(releases, ">=4.7.0 <6.0.0")) {
    throw setupFailure(cliErrorDiagnostics.SETUP_INIT_NUXT_VERSION({ dir: root, scaffolded }), setupExitCodes.conflict)
  }
  if (declaresNuxt5(dependencies.nuxt ?? devDependencies.nuxt)) return { needsNitro: false }

  const nitroDeclarations = [dependencies.nitro, devDependencies.nitro].filter(spec => spec !== undefined)
  for (const spec of nitroDeclarations) {
    const range = typeof spec === "string" ? validRange(spec.replace(/^npm:nitro@/u, "")) : null
    if (!range || !minVersion(range) || !range.split("||").every(branch => satisfies(branch, nuxtNitroRange) || subset(branch, nuxtNitroRange))) {
      throw setupFailure(cliErrorDiagnostics.SETUP_INIT_NITRO_VERSION({ dir: root, range: nuxtNitroRange, scaffolded }), setupExitCodes.conflict)
    }
  }
  return { needsNitro: nitroDeclarations.length === 0 }
}

async function planWithAnswers(args: InitInputs, root: string, state: DirState, context: Pick<ViteHubCliContext, "env" | "rootDir">, prompts: InitPrompts | undefined, canReviseFeatures: boolean): Promise<InitPlanned> {
  const initialOptions = [...args.options]
  const asked = new Set<string>()
  for (;;) {
    try {
      return await planInit(args, root, state, context)
    }
    catch (error: unknown) {
      if (!prompts || !isSetupFailure(error) || error.exitCode !== setupExitCodes.inputNeeded) throw error
      const missing = error.details.missing ?? []
      let answered = false
      for (const item of missing) {
        if (asked.has(item.field)) continue
        asked.add(item.field)
        if (item.field === "auth") {
          if (await prompts.confirm({ initialValue: true, message: "Enable Auth for signed MCP requests?" })) {
            args.features = [...args.features, "auth"]
            answered = true
          }
          continue
        }
        const value = await askOption(prompts, item)
        if (value === undefined) continue
        args.options.push(`${item.field}=${value}`)
        answered = true
      }
      if (answered) continue
      if (!canReviseFeatures || !missing.length) throw error
      prompts.error(error.message.replace(/^\[vitehub\] /u, ""))
      args.features = await askFeatures(prompts, args.host)
      const selected = new Set([...args.features, ...initialOptions.map(option => option.split(".", 1)[0])])
      args.options = args.options.filter(option => selected.has(option.split(".", 1)[0]))
      asked.clear()
    }
  }
}

async function terminalWizard(env: NodeJS.ProcessEnv): Promise<InitPrompts | undefined> {
  return interactiveTerminal(env) ? await terminalPrompts() : undefined
}

async function askDir(args: SetupInitArgs, prompts: InitPrompts, context: Pick<ViteHubCliContext, "env" | "rootDir">): Promise<{ dir: string, state: DirState }> {
  for (;;) {
    const dir = args.dir ?? await prompts.text({ defaultValue: "vitehub-app", message: "Folder of the app" })
    try {
      return { dir, state: await readDir(resolve(context.rootDir, dir), context.env) }
    }
    catch (error: unknown) {
      if (args.dir !== undefined) throw error
      if (hasErrorCode(error, "ENOTDIR")) prompts.error(`${dir} is not a folder. Choose a folder.`)
      else if (isSetupFailure(error)) prompts.error(error.message.replace(/^\[vitehub\] /u, ""))
      else throw error
    }
  }
}

function askFeatures(prompts: InitPrompts, host: InitHost): Promise<FeatureId[]> {
  return prompts.multiselect({ message: "Features (space to select, enter for none)", options: pickableFeatures(host) })
}

async function askInputs(args: SetupInitArgs, prompts: InitPrompts, context: Pick<ViteHubCliContext, "env" | "rootDir">): Promise<InitInputs | TemplateInputs | FromInputs> {
  if (args.from !== undefined) return { ...args, dir: args.dir ?? await prompts.text({ defaultValue: defaultFromDir(args.from), message: "Folder of the app" }), from: args.from }
  const { dir, state } = await askDir(args, prompts, context)
  if (args.template) return { ...args, dir, template: args.template }
  const found = state.kind === "adopt" && state.project.framework !== "none" ? state.project.framework : undefined
  const offerTemplates = state.kind === "create" && args.host === undefined && args.features === undefined && !args.options.length && !args.nuxtNightly
  const start = args.framework ?? (found === "nuxt" || found === "vite" ? found : await prompts.select<InitFramework | InitTemplate>({
    initialValue: "vite",
    message: "Start from",
    options: [
      { hint: "an empty app", label: "Vite", value: "vite" },
      { hint: "an empty app", label: "Nuxt", value: "nuxt" },
      ...(offerTemplates ? initTemplates.map(value => ({ hint: initTemplateInfo[value].description, label: `${initTemplateInfo[value].title} (${initTemplateInfo[value].framework === "vite" ? "Vite" : "Nuxt"})`, value })) : []),
    ],
  }))
  if (start !== "vite" && start !== "nuxt") return { ...args, dir, template: start }
  const framework = start
  const currentHost = state.kind === "adopt" ? lockedHost(state.project, context.env) : undefined
  const host = args.host ?? currentHost ?? await prompts.select<InitHost>({ message: "Host", options: initHosts.map(value => ({ label: value, value })) })
  if (host === "unknown") throw setupFailure(cliErrorDiagnostics.SETUP_INIT_HOST_MIGRATION({ host }), setupExitCodes.conflict)
  const features = args.features ?? await askFeatures(prompts, host)
  return { ...args, dir, features, framework, host }
}

function npmCreateHint(env: NodeJS.ProcessEnv): string {
  return env.npm_command === "init" || env.npm_command === "create" ? " With `npm create`, put `--` before the flags: `npm create vitehub@latest -- my-app --host node --features kv --yes`." : ""
}

async function readInputs(args: SetupInitArgs, prompts?: InitPrompts, context: Pick<ViteHubCliContext, "env" | "rootDir"> = { env: {}, rootDir: process.cwd() }): Promise<InitInputs | TemplateInputs | FromInputs> {
  if (prompts) return askInputs(args, prompts, context)
  if (args.from !== undefined) {
    if (args.dir !== undefined) return { ...args, dir: args.dir, from: args.from }
    throw setupFailure(cliErrorDiagnostics.SETUP_INPUT_NEEDED({ message: `[vitehub] Pass the app folder, such as \`vitehub init my-app --from <url|file.zip>\`, when running without an interactive terminal.${npmCreateHint(context.env)}` }), setupExitCodes.inputNeeded, {
      missing: [{ field: "dir" }],
      rerun: fromCommand({ ...args, dir: "<dir>", from: args.from }),
    })
  }
  if (args.template) {
    if (args.dir !== undefined) return { ...args, dir: args.dir, template: args.template }
    throw setupFailure(cliErrorDiagnostics.SETUP_INPUT_NEEDED({ message: `[vitehub] Pass the app folder, such as \`vitehub init my-app --template ${args.template}\`, when running without an interactive terminal.${npmCreateHint(context.env)}` }), setupExitCodes.inputNeeded, {
      missing: [{ field: "dir" }],
      rerun: templateCommand({ ...args, dir: "<dir>", template: args.template }),
    })
  }
  const missing: (SetupMissing & { sentence: string })[] = []
  if (args.dir === undefined) missing.push({ field: "dir", sentence: "Pass the app folder, such as `vitehub init my-app`," })
  if (args.host === undefined) missing.push({ choices: initHosts, field: "host", sentence: `Pass --host (${initHosts.join(", ")})` })
  if (args.features === undefined) missing.push({ choices: featureIds, field: "features", sentence: "Pass --features with feature ids separated by commas, such as `--features kv,queue` (run `vitehub catalog` to list them)," })
  if (!missing.length) return { ...args, dir: args.dir!, features: args.features!, host: args.host! }
  const message = `${missing.map(item => `${item.sentence} when running without an interactive terminal.`).join(" ")}${npmCreateHint(context.env)}`
  throw setupFailure(cliErrorDiagnostics.SETUP_INPUT_NEEDED({ message: `[vitehub] ${message}` }), setupExitCodes.inputNeeded, {
    missing: missing.map(({ sentence: _sentence, ...item }) => item),
    rerun: rerunInit(args, {
      dir: args.dir ?? "<dir>",
      nuxtNightly: args.nuxtNightly,
      options: args.options,
      ...(args.features ? { features: args.features } : {}),
      ...(args.host ? { host: args.host } : {}),
      ...(args.framework ? { framework: args.framework } : {}),
      ...(args.pm ? { pm: args.pm } : {}),
    }),
  })
}

function writePlan(plan: SetupInitPlan, context: ViteHubCliContext): void {
  if (plan.scaffold) context.stdout.write(`Run: ${plan.scaffold.command}\n`)
  for (const change of plan.changes) {
    if (change.kind === "create") context.stdout.write(`create ${change.path}\n`)
    else context.stdout.write(change.diff.endsWith("\n") ? change.diff : `${change.diff}\n`)
  }
  const lines = [
    ...(plan.install.command ? [`Install: ${plan.install.command}`] : []),
    ...(plan.implied.length ? [`Also turns on: ${plan.implied.join(", ")}`] : []),
    ...stackLines(plan.stack),
  ]
  context.stdout.write(`${lines.join("\n")}\n`)
}

function stackLines(stack: SetupStack): string[] {
  const { command, omissions } = setupStackLabels(stack)
  return [`Stack: ${command}`, ...(omissions ? [`Stack omissions: ${omissions}`] : [])]
}

function writeResult(plan: SetupInitPlan, context: ViteHubCliContext): void {
  const features = plan.features.length ? ` with ${plan.features.join(", ")}` : ""
  if (plan.status === "unchanged") context.stdout.write(`${plan.root} already has this stack. Nothing to change.\n`)
  else context.stdout.write(`${plan.mode === "create" ? "Created" : "Set up"} ${plan.root} for ${plan.host}${features}.\n`)
  context.stdout.write(`${stackLines(plan.stack).join("\n")}\n`)
  context.stdout.write(`\nNext steps:\n${plan.nextSteps.map(step => `- ${step}`).join("\n")}\n`)
}

function templateCommand(args: TemplateInputs): string {
  return [
    initCommandPrefix,
    shellQuote(args.dir),
    "--template",
    args.template,
    ...(args.pm && args.pm !== "pnpm" ? ["--pm", args.pm] : []),
    ...(args.install ? [] : ["--no-install"]),
    "--yes",
    ...(args.json ? ["--json"] : []),
  ].join(" ")
}

function fromCommand(args: FromInputs): string {
  return [
    initCommandPrefix,
    shellQuote(args.dir),
    "--from",
    shellQuote(args.from),
    ...(args.pm && args.pm !== "pnpm" ? ["--pm", args.pm] : []),
    ...(args.install ? [] : ["--no-install"]),
    "--yes",
    ...(args.json ? ["--json"] : []),
  ].join(" ")
}

async function checkTemplateDir(root: string): Promise<void> {
  if (!existsSync(root)) return
  const entries = (await readdir(root)).filter(entry => entry !== ".git")
  if (entries.length) throw setupFailure(cliErrorDiagnostics.SETUP_INIT_TEMPLATE_DIR({ dir: root }), setupExitCodes.conflict)
}

function planTemplate(args: TemplateInputs, root: string, context: Pick<ViteHubCliContext, "env" | "rootDir">, version: string): SetupInitTemplatePlan {
  const detected = detectPackageManager(root, undefined, context.env)
  const packageManager = args.pm ?? (detected.packageManagerSource === "default" ? "pnpm" : detected.packageManager)
  const info = initTemplateInfo[args.template]
  const source = templateSource(args.template, version)
  const [command, commandArgs] = dlx(packageManager, gigetPackage, [source, args.dir])
  const install = `${packageManager} install`
  return {
    download: { command: [command, ...commandArgs.map(shellQuote)].join(" ") },
    framework: info.framework,
    install: { command: install },
    mode: "create",
    nextSteps: [
      ...(root === resolve(context.rootDir) ? [] : [`cd ${shellQuote(args.dir)}`]),
      ...(args.install ? [] : [`Install the packages: ${install}`]),
      info.framework === "vite"
        ? "Read README.md for the rest of the setup."
        : "Read README.md for the rest of the setup, such as database migrations and the owner claim.",
      `Start the dev server: ${runScript(packageManager, "dev")}`,
    ],
    packageManager,
    root,
    source,
    status: "planned",
    template: args.template,
  }
}

async function applyTemplate(plan: SetupInitTemplatePlan, version: string, install: boolean, context: ViteHubCliContext): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), "vitehub-template-"))
  try {
    const target = join(work, "app")
    const [command, commandArgs] = dlx(plan.packageManager, gigetPackage, [plan.source, target])
    const result = await context.spawn(command, commandArgs, { cwd: work, env: context.env, stdout: "stderr" })
    if (result.exitCode !== 0) throw setupFailure(cliErrorDiagnostics.SETUP_INIT_TEMPLATE_DOWNLOAD_FAILED({ command: plan.download.command, exitCode: result.exitCode ?? result.signal }), setupExitCodes.error)
    if (!isCompleteTemplate(target)) throw setupFailure(cliErrorDiagnostics.SETUP_INIT_TEMPLATE_MISSING({ source: plan.source, template: plan.template, version }), setupExitCodes.error)
    const manifestFile = join(target, "package.json")
    const manifest: JsonValue = JSON.parse(await readFile(manifestFile, "utf8"))
    if (isRecord(manifest)) {
      const updated: Record<string, JsonValue> = { ...manifest, name: packageNameOf(plan.root) }
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        const dependencies = manifest[field]
        if (!isRecord(dependencies)) continue
        updated[field] = Object.fromEntries(Object.entries(dependencies).map(([name, range]) => [
          name,
          name === "vite-hub" || name.startsWith("@vite-hub/") ? version : range,
        ]))
      }
      await writeFile(manifestFile, `${JSON.stringify(updated, null, 2)}\n`)
    }
    if (plan.packageManager === "pnpm" && !pnpmWorkspaceFile(target)) {
      await writeFile(join(target, "pnpm-workspace.yaml"), templatePnpmWorkspace[plan.template])
    }
    await mkdir(plan.root, { recursive: true })
    for (const entry of await readdir(target)) await cp(join(target, entry), join(plan.root, entry), { errorOnExist: true, force: false, recursive: true })
  }
  finally {
    await rm(work, { force: true, recursive: true })
  }
  if (!install) return
  const result = await context.spawn(plan.packageManager, ["install"], { cwd: plan.root, env: context.env, stdout: "stderr" })
  if (result.exitCode !== 0) throw setupFailure(cliErrorDiagnostics.SETUP_INSTALL_FAILED({ command: plan.install.command, exitCode: result.exitCode ?? result.signal, filesWritten: true }), setupExitCodes.error)
}

function writeTemplatePlan(plan: SetupInitTemplatePlan, install: boolean, context: ViteHubCliContext): void {
  context.stdout.write(`Download: ${plan.download.command}\n${install ? `Install: ${plan.install.command}\n` : ""}`)
}

async function runTemplate(args: TemplateInputs, prompts: InitPrompts | undefined, context: ViteHubCliContext): Promise<number> {
  const root = resolve(context.rootDir, args.dir)
  await checkTemplateDir(root)
  const version = templateVersion()
  const plan = planTemplate(args, root, context, version)
  if (args.dryRun) {
    if (args.json) writeSetupJson(context, plan)
    else writeTemplatePlan(plan, args.install, context)
    return setupExitCodes.done
  }
  if (!args.yes) {
    if (!prompts) {
      if (!args.json) writeTemplatePlan(plan, args.install, context)
      throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] `vitehub init` writes files and was not confirmed. Without a terminal, pass --yes." }), setupExitCodes.inputNeeded, {
        data: plan,
        rerun: templateCommand(args),
      })
    }
    writeTemplatePlan(plan, args.install, context)
    if (!await prompts.confirm({ initialValue: true, message: "Create the app?" })) throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] The change was not confirmed. Nothing was written." }), setupExitCodes.error)
  }
  await applyTemplate(plan, version, args.install, context)
  const applied: SetupInitTemplatePlan = { ...plan, status: "applied" }
  if (args.json) writeSetupJson(context, applied)
  else context.stdout.write(`Created ${root} from the ${initTemplateInfo[args.template].title} template of ViteHub v${version}.\n\nNext steps:\n${applied.nextSteps.map(step => `- ${step}`).join("\n")}\n`)
  return setupExitCodes.done
}

export interface SetupInitFromPlan {
  status: "planned" | "applied"
  root: string
  mode: "create"
  from: string
  source: FromProject["source"]
  example?: string
  packageManager: SetupPackageManager
  /** The number of files that the command writes. */
  files: number
  edited: readonly string[]
  added: readonly string[]
  removed: readonly string[]
  install: { command: string }
  /** Why the command does not install automatically for this source. */
  installSkippedReason?: string
  nextSteps: readonly string[]
}

function planFrom(args: FromInputs, project: FromProject, root: string, context: Pick<ViteHubCliContext, "env" | "rootDir">): SetupInitFromPlan {
  const detected = detectPackageManager(root, undefined, context.env)
  const packageManager = args.pm ?? (detected.packageManagerSource === "default" ? "pnpm" : detected.packageManager)
  const install = `${packageManager} install`
  const skipped = project.installSkippedReason
  const installs = args.install && skipped === undefined
  return {
    added: project.added,
    edited: project.edited,
    files: Object.keys(project.files).length + Object.keys(project.assets).length,
    from: args.from,
    install: { command: install },
    mode: "create",
    nextSteps: [
      ...(root === resolve(context.rootDir) ? [] : [`cd ${shellQuote(args.dir)}`]),
      ...(installs ? [] : [`Install the packages: ${install}`]),
      `Start the dev server: ${runScript(packageManager, "dev")}`,
    ],
    packageManager,
    removed: project.removed,
    root,
    source: project.source,
    status: "planned",
    ...(project.example === undefined ? {} : { example: project.example }),
    ...(skipped === undefined ? {} : { installSkippedReason: skipped }),
  }
}

function writeFromPlan(plan: SetupInitFromPlan, install: boolean, context: ViteHubCliContext): void {
  const lines = [
    `Write ${plan.files} files to ${plan.root}`,
    ...plan.edited.map(path => `edited ${path}`),
    ...plan.added.map(path => `added ${path}`),
    ...plan.removed.map(path => `removed ${path}`),
    ...(install && plan.installSkippedReason === undefined ? [`Install: ${plan.install.command}`] : []),
  ]
  context.stdout.write(`${lines.join("\n")}\n`)
  if (plan.installSkippedReason !== undefined) context.stderr.write(`Warning: ${plan.installSkippedReason}\n`)
}

async function runFrom(args: FromInputs, prompts: InitPrompts | undefined, context: ViteHubCliContext): Promise<number> {
  const root = resolve(context.rootDir, args.dir)
  await checkTemplateDir(root)
  const project = await readFromProject(args.from, context)
  const plan = planFrom(args, project, root, context)
  if (args.dryRun) {
    if (args.json) writeSetupJson(context, plan)
    else writeFromPlan(plan, args.install, context)
    return setupExitCodes.done
  }
  if (!args.yes) {
    if (!prompts) {
      if (!args.json) writeFromPlan(plan, args.install, context)
      throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] `vitehub init` writes files and was not confirmed. Without a terminal, pass --yes." }), setupExitCodes.inputNeeded, {
        data: plan,
        rerun: fromCommand(args),
      })
    }
    writeFromPlan(plan, args.install, { ...context, stdout: context.stderr })
    if (!await prompts.confirm({ initialValue: true, message: "Create the app?" })) throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] The change was not confirmed. Nothing was written." }), setupExitCodes.error)
  }
  await writeFromProject(project, root, packageNameOf(root))
  if (args.install && plan.installSkippedReason === undefined) {
    const result = await context.spawn(plan.packageManager, ["install"], { cwd: root, env: context.env, stdout: "stderr" })
    if (result.exitCode !== 0) throw setupFailure(cliErrorDiagnostics.SETUP_INSTALL_FAILED({ command: plan.install.command, exitCode: result.exitCode ?? result.signal, filesWritten: true }), setupExitCodes.error)
  }
  const applied: SetupInitFromPlan = { ...plan, status: "applied" }
  if (args.json) writeSetupJson(context, applied)
  else {
    if (plan.installSkippedReason !== undefined) context.stderr.write(`Warning: ${plan.installSkippedReason}\n`)
    context.stdout.write(`Created ${root} from ${args.from}.\n\nNext steps:\n${applied.nextSteps.map(step => `- ${step}`).join("\n")}\n`)
  }
  return setupExitCodes.done
}

/** Runs `vitehub init`. `wizard` gives the prompts for a person at a terminal; tests pass fake prompts. */
export async function runInit(rawArgs: string[], context: ViteHubCliContext, wizard: () => Promise<InitPrompts | undefined> = () => terminalWizard(context.env)): Promise<number> {
  let json = rawArgs.includes("--json")
  try {
    const parsed = readInitArgs(rawArgs)
    json = parsed.json
    if (parsed.help) {
      context.stdout.write(`Usage: ${usage}\n\n${initCommandDefinition.description}\n`)
      return setupExitCodes.done
    }
    const prompts = parsed.json ? undefined : await wizard()
    const args = await readInputs(parsed, prompts, context)
    if (isFromInputs(args)) return await runFrom(args, prompts, context)
    if (isTemplateInputs(args)) return await runTemplate(args, prompts, context)
    const root = resolve(context.rootDir, args.dir)
    const state = await readDir(root, context.env)
    let planned = await planWithAnswers(args, root, state, context, prompts, parsed.features === undefined)
    const plan: SetupInitPlan = {
      ...planned.plan,
      stack: await setupStack(planned.stackProject, setupStatus(planned.stackProject, context.env)),
    }
    if (plan.status === "unchanged" || args.dryRun) {
      if (args.json) writeSetupJson(context, plan)
      else if (plan.status === "unchanged") writeResult(plan, context)
      else writePlan(plan, context)
      return setupExitCodes.done
    }
    if (!args.yes) {
      if (!prompts) {
        if (!args.json) writePlan(plan, context)
        throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] `vitehub init` writes files and was not confirmed. Without a terminal, pass --yes." }), setupExitCodes.inputNeeded, {
          data: plan,
          rerun: planned.rerun,
        })
      }
      writePlan(plan, { ...context, stdout: context.stderr })
      if (!await prompts.confirm({ initialValue: plan.mode === "create", message: plan.mode === "create" ? "Create the app?" : "Apply these changes?" })) throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] The change was not confirmed. Nothing was written." }), setupExitCodes.error)
    }
    if (planned.scaffold) {
      await scaffoldNuxt(planned, context)
      planned = await planInit({ ...args, pm: plan.packageManager }, root, await readDir(root, context.env), context)
    }
    await applyInit(planned, args.install, context, !!plan.scaffold)
    const project = await readSetupProject(root, context.env)
    const applied: SetupInitPlan = {
      ...planned.plan,
      mode: plan.mode,
      stack: await setupStack(project, setupStatus(project, context.env)),
      status: "applied",
      ...(plan.scaffold ? { scaffold: plan.scaffold } : {}),
    }
    if (args.json) writeSetupJson(context, applied)
    else writeResult(applied, context)
    return setupExitCodes.done
  }
  catch (error: unknown) {
    return writeSetupError(context, json, error)
  }
}

export const initCommandDefinition: ViteHubCliCommand = {
  description: "Create a ViteHub app in a folder, or set up an existing Vite or Nuxt app, with a host and features. --template starts a new app from a ViteHub template. --from starts from a browser demo URL or a .zip.",
  name: "init",
  run: (args, context) => runInit(args, context),
  usage,
}
