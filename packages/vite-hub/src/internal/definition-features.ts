import { relative, resolve } from "node:path"

import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { hasDefinitionFiles, hasServerDatabaseDefinitions } from "@vite-hub/internal/definition-catalog"
import { features } from "@vite-hub/internal/features"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { forgetPackageChecks, installCommandArguments, isPackageInstalled, optionalFeaturePackages } from "./optional-owners.ts"
import { ownerModules } from "./owner-modules.ts"

import type { Plugin } from "vite"

/**
 * The features that a Definition file turns on when the app does not set their key, such as Auth with
 * `server/auth.ts`, Database with `server/databases/`, or Queue with `server/queues/`. `x: false` keeps a feature off, and `x: {…}` sets its options.
 * The feature catalog lists the files of each feature in `enabledByDiscovery`.
 */
const definitionFeatureIds = ["agent", "auth", "browser", "channels", "connections", "database", "queue", "realtime", "schedule", "workflow", "workspace"] as const

type DefinitionFeature = (typeof definitionFeatureIds)[number]

type DefinitionFeatureOptions = { [K in Exclude<DefinitionFeature, "channels">]?: unknown } & {
  channels?: boolean | { projectRoot?: string }
}

interface DefinitionProject {
  projectRoot: string
  viteRoot?: string
  serverDirs?: readonly string[]
}

export function findAuthDefinitionFile(project: DefinitionProject): string | undefined {
  if (ownerModules.authVite) return ownerModules.authVite.discoverProjectAuthDefinition(project)?.definition.handler
  const names = features.auth.enabledByDiscovery ?? []
  return [project.viteRoot ?? project.projectRoot, project.projectRoot].flatMap(root => [
    ...(project.serverDirs ?? [resolve(root, "server")]).flatMap(directory => names.map(name => resolve(directory, name))),
    ...names.map(name => resolve(root, `server.${name}`)),
  ]).find(hasDefinitionFiles)
}

export function findAuthActivationFile(project: DefinitionProject): string | undefined {
  return findAuthDefinitionFile(project) ?? ownerModules.authVite?.discoverAuthExtensions(project.projectRoot, project)[0]
}

/** The first Definition file or folder of each feature whose key is unset, relative to the project root. */
function discoverDefinitionFeatures(options: DefinitionFeatureOptions, project: DefinitionProject): Map<DefinitionFeature, string> {
  const serverDirs = project.serverDirs ?? ["server"]
  const found = new Map<DefinitionFeature, string>()
  for (const id of definitionFeatureIds) {
    if (options[id] !== undefined) continue
    const file = id === "auth" ? findAuthActivationFile(project) : serverDirs.flatMap(directory => (features[id].enabledByDiscovery ?? []).map(name => resolve(project.projectRoot, directory, name)))
      .find(id === "database" ? hasServerDatabaseDefinitions : hasDefinitionFiles)
    if (file) found.set(id, relative(project.projectRoot, file))
  }
  // The Agent package serves the route of a Channel that receives webhooks, so that Channel file turns Agents on too.
  const channels = found.has("channels") || (options.channels !== undefined && options.channels !== false)
  if (channels && options.agent === undefined && !found.has("agent")) {
    const channelRoot = typeof options.channels === "object" ? options.channels.projectRoot : undefined
    const discovery = {
      projectRoot: channelRoot ? resolve(project.viteRoot ?? project.projectRoot, channelRoot) : project.projectRoot,
      serverDirs: channelRoot ? undefined : project.serverDirs?.map(directory => resolve(project.projectRoot, directory)),
    }
    const inbound = ownerModules.channelsVite?.findWebhookChannel(discovery)
    if (inbound) found.set("agent", relative(project.projectRoot, inbound.handler))
    else if (ownerModules.agentVite) {
      const channel = ownerModules.channelsVite?.discoverChannelDefinitions?.({ rootDir: discovery.projectRoot, serverDirs: discovery.serverDirs })[0]
      if (channel) found.set("agent", relative(project.projectRoot, channel.handler))
    }
  }
  return found
}

function missingPackages(id: DefinitionFeature): string[] {
  return optionalFeaturePackages[id].filter(name => !isPackageInstalled(name))
}

/**
 * Turns on each feature whose key is unset and whose Definition file exists. It fails with the `pnpm add` command when
 * a Definition file exists and its package is not installed.
 */
export function resolveDefinitionFeatures<T extends DefinitionFeatureOptions>(options: T, project: DefinitionProject): T {
  const found = discoverDefinitionFeatures(options, project)
  if (!found.size) return options
  checkDefinitionPackages(found)
  return { ...options, ...Object.fromEntries([...found.keys()].map(id => [id, true])) }
}

export function checkDefinitionPackages(found: ReadonlyMap<DefinitionFeature, string>) {
  let missing = [...found.keys()].filter(id => missingPackages(id).length)
  if (missing.length) {
    // The app can install a package after an earlier check, such as after this error in a dev session. Check again.
    forgetPackageChecks()
    missing = missing.filter(id => missingPackages(id).length)
  }
  if (missing.length) {
    const packages = [...new Set(missing.flatMap(missingPackages))]
    throw viteHubErrorDiagnostics.VITE_HUB_DEFINITION_PACKAGE_MISSING({
      definitions: missing.map(id => `${found.get(id)} turns ${features[id].title} on`).join(", and "),
      install: installCommandArguments(packages),
      off: missing.map(id => `\`${id}: false\``).join(", "),
      packages: packages.join(", "),
    })
  }
}

/**
 * `vitehub()` looks for Definition files in the project of the working directory, because Vite gives the plugins its
 * root only later. This plugin fails the build when the Vite root is another project with other Definition files, so a
 * feature is never on or off by mistake.
 */
export function definitionFeaturesRootPlugin(options: DefinitionFeatureOptions, project: DefinitionProject, validate?: () => void): Plugin {
  const guessed = [...discoverDefinitionFeatures(options, project).keys()]
  return {
    name: "vite-hub/definition-features-root",
    configResolved(config) {
      // SAFETY: The resolved config keeps ViteHub's shared keys from the config hook.
      const viteConfig = config as typeof config & { [VITEHUB_PROJECT_ROOT]?: string, [VITEHUB_SERVER_DIRS]?: string[] }
      const projectRoot = viteConfig[VITEHUB_PROJECT_ROOT] ? resolve(viteConfig[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(config.root)
      const serverDirs = viteConfig[VITEHUB_SERVER_DIRS]
      if (projectRoot !== project.projectRoot || serverDirs || resolve(config.root) !== (project.viteRoot ?? project.projectRoot)) {
        const found = discoverDefinitionFeatures(options, { projectRoot, serverDirs, viteRoot: config.root })
        const changed = definitionFeatureIds.filter(id => found.has(id) !== guessed.includes(id))
        if (changed.length) throw viteHubErrorDiagnostics.VITE_HUB_DEFINITION_ROOT_MISMATCH({
          keys: changed.map(id => `\`${id}\``).join(", "),
          projectRoot,
          workingDirectory: project.projectRoot,
        })
      }
      validate?.()
    },
  }
}
