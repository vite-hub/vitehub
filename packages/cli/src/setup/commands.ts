import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { addCommand } from "./add.ts"
import { setupCatalog } from "./catalog.ts"
import { loginCommand, logoutCommand } from "./console-auth.ts"
import { consoleCommands } from "./console-operations.ts"
import { deployCommand } from "./deploy.ts"
import { deploymentsCommand, liveLabel, readSetupLive, STATUS_HOST_TIMEOUT_MS } from "./deployments.ts"
import { readSetupArgs, setupExitCodes, table, writeSetupError, writeSetupJson } from "./envelope.ts"
import { initCommandDefinition, setupStack } from "./init.ts"
import { linkSetupProject, readLinkHostOption, readSetupLinkState, SETUP_LINK_FILE, unlinkSetupProject } from "./link.ts"
import { pluginCommand } from "./plugin.ts"
import { readSetupProject } from "./project.ts"
import { removeCommand } from "./remove.ts"
import { setupStackLabels } from "./stack.ts"
import { setupStatus } from "./status.ts"
import { updateCommand } from "./update.ts"

import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { SetupLiveStatus } from "./deployments.ts"
import type { SetupLinkResult, SetupLinkStatus } from "./link.ts"
import type { SetupStack } from "./stack.ts"
import type { SetupFeatureStatus, SetupStatus } from "./status.ts"

function supportLabel(support: SetupFeatureStatus["support"]): string {
  if (support.level === "unknown") return "unknown"
  if (support.level === "unsupported") return "-"
  return support.level === "explicit" ? `${support.display} (set ${support.option})` : support.display
}

function writeHelp(command: ViteHubCliCommand, context: ViteHubCliContext): number {
  context.stdout.write(`Usage: ${command.usage}\n\n${command.description}\n`)
  return setupExitCodes.done
}

async function runSetupCommand(command: ViteHubCliCommand, args: string[], context: ViteHubCliContext, body: (json: boolean) => Promise<number>): Promise<number> {
  const json = args.includes("--json")
  try {
    const parsed = readSetupArgs(args, command.usage)
    if (parsed.help) return writeHelp(command, context)
    return await body(parsed.json)
  }
  catch (error: unknown) {
    return writeSetupError(context, json, error)
  }
}

const catalogCommand: ViteHubCliCommand = {
  description: "List every ViteHub feature and how each host supports it. Needs no project.",
  name: "catalog",
  run: (args, context) => runSetupCommand(catalogCommand, args, context, async (json) => {
    const catalog = setupCatalog()
    if (json) {
      writeSetupJson(context, catalog)
      return setupExitCodes.done
    }
    context.stdout.write(`${table([
      ["feature", ...catalog.hosts],
      ...catalog.features.map(feature => [feature.id, ...catalog.hosts.map(host => supportLabel(feature.hosts[host]))]),
    ])}\n\n"-" is unsupported. Run \`vitehub catalog --json\` for packages, docs, and details.\n`)
    return setupExitCodes.done
  }),
  usage: "vitehub catalog [--json]",
}

function configLabel(config: SetupStatus["config"]): string {
  if ("form" in config) return `${config.file} (${config.form})${config.vitehubConfig ? ` + ${config.vitehubConfig}` : ""}`
  const at = config.file ? `${config.file}${config.line === undefined ? "" : `:${config.line}`}: ` : ""
  return `${at}manual (${config.manual})`
}

function linkLabel(status: SetupLinkStatus): string {
  if (!status.targets.length) return "none (run `vitehub link`)"
  return status.targets.map((link) => {
    const account = link.account ? ` in ${link.account.name ?? link.account.id}` : ""
    const notes = [...(status.targets.length > 1 && link.host === status.default ? ["default"] : []), ...(link.verified ? [] : ["not verified"])]
    return `${link.project.name} on ${link.host}${account}${notes.length ? ` (${notes.join(", ")})` : ""}`
  }).join("; ")
}

function credentialsLabel(credentials: SetupLinkStatus["credentials"]): string {
  if (!credentials) return "not needed"
  if (credentials.ok && credentials.host === "vercel" && credentials.source === "host-cli") return "vercel (vercel login; deploy uses it. Set VERCEL_TOKEN for link checks, provision, and live status)"
  if (credentials.ok) return `${credentials.host} (${credentials.source})`
  return "unknown" in credentials ? `unknown: ${credentials.fix}` : `missing: ${credentials.fix}`
}

function writeStatus(status: SetupStatus & SetupLinkStatus & SetupLiveStatus & { stack: SetupStack | null }, context: ViteHubCliContext): void {
  const shown = status.features.filter(feature => feature.enabled !== "off")
  const off = status.features.length - shown.length
  const stack = status.stack ? setupStackLabels(status.stack) : undefined
  context.stdout.write(`${table([
    ["root", status.root],
    ["framework", status.framework],
    ["config", configLabel(status.config)],
    ["host", `${status.host.name} (${status.host.source})`],
    ["packages", status.packageManager],
    ["link", linkLabel(status)],
    ["credentials", credentialsLabel(status.credentials)],
    ["live", liveLabel(status)],
    ...(stack ? [["stack", stack.command]] : []),
    ...(stack?.omissions ? [["stack omissions", stack.omissions]] : []),
  ])}\n\n`)
  if (shown.length) {
    context.stdout.write(`${table([
      ["feature", "state", "support", "fix"],
      ...shown.map(feature => [feature.id, feature.reason === "config" ? feature.enabled : `${feature.enabled} (${feature.reason})`, supportLabel(feature.support), feature.fix ?? ""]),
    ])}\n\n`)
  }
  context.stdout.write(`${off} features are off. Run \`vitehub catalog\` to list them.\n`)
}

interface CheckoutStatusModule {
  formatWorkspaceStatus: (status: unknown) => string
  localCheckoutStatus: (rootDir: string) => Promise<unknown[] | undefined>
}

function isCheckoutStatusModule(value: unknown): value is CheckoutStatusModule {
  return Object(value) === value && typeof Reflect.get(Object(value), "formatWorkspaceStatus") === "function" && typeof Reflect.get(Object(value), "localCheckoutStatus") === "function"
}

async function readCheckouts(root: string): Promise<{ statuses: unknown[], text: string } | { error: string } | undefined> {
  if (!existsSync(join(root, "vitehub.lock"))) return undefined
  const require = createRequire(join(root, "package.json"))
  for (const specifier of ["@vite-hub/workspace/checkout", "vite-hub/workspace/checkout"]) {
    let module: unknown
    try {
      module = await import(pathToFileURL(require.resolve(specifier)).href)
    }
    catch {
      continue
    }
    if (!isCheckoutStatusModule(module)) continue
    try {
      const statuses = await module.localCheckoutStatus(root) ?? []
      return { statuses, text: statuses.map(status => module.formatWorkspaceStatus(status)).join("") }
    }
    catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  return { error: "vitehub.lock lists checkout folders, but the project does not install vite-hub or @vite-hub/workspace to read them." }
}

const statusCommand: ViteHubCliCommand = {
  description: "Show the host, the features, and the live deployment of this project. It also shows what each enabled feature still needs, and the checkout folders of vitehub.lock. Reads the config without running it. --offline skips the host request.",
  name: "status",
  run: (args, context) => {
    const offline = args.includes("--offline")
    return runSetupCommand(statusCommand, args.filter(arg => arg !== "--offline"), context, async (json) => {
      const project = await readSetupProject(context.rootDir, context.env)
      const features = setupStatus(project, context.env)
      const signal = offline ? undefined : AbortSignal.timeout(STATUS_HOST_TIMEOUT_MS)
      const state = await readSetupLinkState(project, features.host.name, context, { offline, signal })
      const status = {
        ...features,
        ...state.status,
        ...await readSetupLive(project.root, state.link, state.credentials, context, { offline, signal }),
        stack: "manual" in features.config && features.config.manual === "no-vitehub" ? null : await setupStack(project, features),
      }
      const checkouts = await readCheckouts(status.root)
      if (json) {
        writeSetupJson(context, checkouts === undefined ? status : { ...status, checkouts: "error" in checkouts ? { error: checkouts.error } : checkouts.statuses })
        return setupExitCodes.done
      }
      writeStatus(status, context)
      if (checkouts) context.stdout.write(`\nCheckouts (vitehub.lock):\n${"error" in checkouts ? `${checkouts.error}\n` : checkouts.text}`)
      return setupExitCodes.done
    })
  },
  usage: "vitehub status [--offline] [--json]",
}

const linkUsage = "vitehub link [--host <host>] [--project <name>] [--account <id>] [--create] [--default] [--json]"

function readLinkArgs(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        account: { type: "string" },
        create: { type: "boolean", default: false },
        default: { type: "boolean", default: false },
        help: { short: "h", type: "boolean", default: false },
        host: { type: "string" },
        json: { type: "boolean", default: false },
        project: { type: "string" },
      },
      strict: true,
    }).values
  }
  catch (error: unknown) {
    throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${error instanceof Error ? error.message : String(error)} Usage: ${linkUsage}` })
  }
}

function writeLinked(result: SetupLinkResult, context: ViteHubCliContext): void {
  const { link } = result
  const account = link.account ? ` in account ${link.account.name ?? link.account.id}` : ""
  context.stdout.write(`${result.created ? "Created and linked" : "Linked"} ${link.project.name} on ${link.host}${account}.\n`)
  if (!link.verified) context.stdout.write(`The ${link.host} API was not asked, so the project is not verified.\n`)
  if (result.hosts.length > 1) context.stdout.write(`Linked hosts: ${result.hosts.join(", ")}. ${result.default ? `\`vitehub deploy\` uses ${result.default} without --host.` : "None is the default, so `vitehub deploy` needs --host."}\n`)
  context.stdout.write(`Wrote ${result.file}. It holds no secret.\n`)
  if (result.gitignore === "added") context.stdout.write("Added .vitehub to .gitignore.\n")
  if (result.gitignore === "no-gitignore") context.stderr.write("[vitehub] The project has no .gitignore. Do not commit the .vitehub folder.\n")
}

const linkCommand: ViteHubCliCommand = {
  description: "Link this project to a project on a host. Each host is one target in .vitehub/link.json, which holds no secret. Linking another host keeps the others. The first host is the default, and --default makes this one the default.",
  name: "link",
  run: async (args, context) => {
    const json = args.includes("--json")
    try {
      const values = readLinkArgs(args)
      if (values.help) return writeHelp(linkCommand, context)
      const project = await readSetupProject(context.rootDir, context.env)
      const result = await linkSetupProject(project, { account: values.account, create: values.create, default: values.default, host: values.host, project: values.project }, context)
      if (json) writeSetupJson(context, result)
      else writeLinked(result, context)
      return setupExitCodes.done
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
  usage: linkUsage,
}

const unlinkUsage = "vitehub unlink [--host <host>] [--json]"

const unlinkCommand: ViteHubCliCommand = {
  description: "Remove the link to the host project, or only the target of --host. The project on the host does not change.",
  name: "unlink",
  run: async (args, context) => {
    const json = args.includes("--json")
    try {
      let values
      try {
        values = parseArgs({ args, options: { help: { short: "h", type: "boolean", default: false }, host: { type: "string" }, json: { type: "boolean", default: false } }, strict: true }).values
      }
      catch (error: unknown) {
        throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${error instanceof Error ? error.message : String(error)} Usage: ${unlinkUsage}` })
      }
      if (values.help) return writeHelp(unlinkCommand, context)
      const host = readLinkHostOption(values.host)
      const project = await readSetupProject(context.rootDir, context.env)
      const removed = await unlinkSetupProject(project.root, host)
      if (json) writeSetupJson(context, { file: SETUP_LINK_FILE, ...(host ? { host } : {}), removed })
      else if (host) context.stdout.write(removed ? `Removed the ${host} target from ${SETUP_LINK_FILE}.\n` : `The project has no ${host} target.\n`)
      else context.stdout.write(removed ? `Removed ${SETUP_LINK_FILE}.\n` : "The project is not linked.\n")
      return setupExitCodes.done
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
  usage: unlinkUsage,
}

/** The setup commands. They run before the CLI loads the project config. */
export const setupCommands: readonly ViteHubCliCommand[] = [initCommandDefinition, addCommand, removeCommand, updateCommand, catalogCommand, statusCommand, linkCommand, unlinkCommand, deployCommand, deploymentsCommand, pluginCommand, loginCommand, logoutCommand, ...consoleCommands]
