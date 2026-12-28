import { existsSync } from "node:fs"
import { relative, resolve } from "node:path"

import { hasObjectOption } from "@vite-hub/internal/build/scan-module"
import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { findDefinitionActivations } from "@vite-hub/internal/build/suffix-definitions"
import { hasDefinitionFiles } from "@vite-hub/internal/definition-catalog"
import { type FeatureConfigKey, featureConfigKeys, featureDiscovery, features } from "@vite-hub/internal/features"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { forgetPackageChecks, installCommandArguments, isPackageInstalled, optionalFeaturePackages } from "./optional-owners.ts"
import { hasOwnerModule, ownerModules } from "./owner-modules.ts"

import type { Plugin } from "vite"

type DefinitionFeature = FeatureConfigKey & keyof typeof optionalFeaturePackages

const definitionFeatureIds = featureConfigKeys.filter((id): id is DefinitionFeature =>
  id !== "comments" && features[id].enabledByDiscovery !== undefined && id in optionalFeaturePackages,
)

type DefinitionFeatureOptions = { [K in Exclude<DefinitionFeature, "channels">]?: unknown } & {
  channels?: boolean | { projectRoot?: string }
}

interface DefinitionProject {
  projectRoot: string
  viteRoot?: string
  serverDirs?: readonly string[]
}

const authDefinitionExtensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]

function hasAnyAuthDefinitionCandidate(project: DefinitionProject): boolean {
  const roots = project.viteRoot && project.viteRoot !== project.projectRoot
    ? [project.viteRoot, project.projectRoot]
    : [project.projectRoot]
  for (const root of roots) {
    const serverDirs = project.serverDirs ?? [resolve(root, "server")]
    for (const directory of serverDirs) {
      for (const extension of authDefinitionExtensions) {
        if (existsSync(resolve(directory, `auth${extension}`))) return true
      }
    }
    for (const extension of authDefinitionExtensions) {
      if (existsSync(resolve(root, `server.auth${extension}`))) return true
    }
  }
  return false
}

function hasAnyAuthExtensionCandidate(project: DefinitionProject): boolean {
  const serverDirs = project.serverDirs ?? [resolve(project.projectRoot, "server")]
  for (const directory of serverDirs) {
    for (const extension of authDefinitionExtensions) {
      if (existsSync(resolve(directory, `auth.extend${extension}`))) return true
    }
  }
  return false
}

export function findAuthDefinitionFile(project: DefinitionProject): string | undefined {
  if (!hasAnyAuthDefinitionCandidate(project)) return undefined
  if (hasOwnerModule("authVite") && ownerModules.authVite) return ownerModules.authVite.discoverProjectAuthDefinition(project)?.definition.handler
  const names = features.auth.enabledByDiscovery ?? []
  return [project.viteRoot ?? project.projectRoot, project.projectRoot].flatMap(root => [
    ...(project.serverDirs ?? [resolve(root, "server")]).flatMap(directory => names.map(name => resolve(directory, name))),
    ...names.map(name => resolve(root, `server.${name}`)),
  ]).find(hasDefinitionFiles)
}

export function findAuthActivationFile(project: DefinitionProject): string | undefined {
  return findAuthDefinitionFile(project)
    ?? (hasAnyAuthExtensionCandidate(project) && hasOwnerModule("authVite") ? ownerModules.authVite?.discoverAuthExtensions(project.projectRoot, project)[0] : undefined)
}

function discoverDefinitionFeatures(options: DefinitionFeatureOptions, project: DefinitionProject): Map<DefinitionFeature, string> {
  const serverDirs = project.serverDirs ?? ["server"]
  const found = new Map<DefinitionFeature, string>()
  for (const id of definitionFeatureIds) {
    if (options[id] !== undefined) continue
    const file = id === "auth" ? findAuthActivationFile(project) : findDefinitionActivations(featureDiscovery(id), project.projectRoot, serverDirs)[0]
    if (file) found.set(id, relative(project.projectRoot, file))
  }
  if (options.workspace === undefined && !found.has("workspace") && options.realtime !== false && hasOwnerModule("realtimeVite")) {
    const hasRealtime = found.has("realtime") || findDefinitionActivations(featureDiscovery("realtime"), project.projectRoot, serverDirs).length > 0
    if (hasRealtime) {
      const inline = ownerModules.realtimeVite?.findInlineWorkspaceDefinition(hasObjectOption, project.projectRoot, project.serverDirs?.map(directory => resolve(project.projectRoot, directory)))
      if (inline) found.set("workspace", relative(project.projectRoot, inline.handler))
    }
  }
  const channels = found.has("channels") || (options.channels !== undefined && options.channels !== false)
  if (!channels) return found
  const channelRoot = typeof options.channels === "object" ? options.channels.projectRoot : undefined
  const discovery = {
    projectRoot: channelRoot ? resolve(project.viteRoot ?? project.projectRoot, channelRoot) : project.projectRoot,
    serverDirs: channelRoot ? undefined : project.serverDirs?.map(directory => resolve(project.projectRoot, directory)),
  }
  if (options.agent === undefined && !found.has("agent")) {
    if (hasOwnerModule("agentVite") && hasOwnerModule("channelsVite") && ownerModules.agentVite) {
      const channel = ownerModules.channelsVite?.discoverChannelDefinitions?.({ rootDir: discovery.projectRoot, serverDirs: discovery.serverDirs })[0]
      if (channel) found.set("agent", relative(project.projectRoot, channel.handler))
    }
  }
  if (options.daemon === undefined && !found.has("daemon") && hasOwnerModule("agentVite")) {
    const gateway = ownerModules.agentVite?.findDiscordGatewayChannel(discovery)
    if (gateway) found.set("daemon", relative(project.projectRoot, gateway.handler))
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
export function definitionFeaturesRootPlugin(options: DefinitionFeatureOptions, project: DefinitionProject, validate?: () => void) {
  const guessed = [...discoverDefinitionFeatures(options, project).keys()]
  return {
    name: "vite-hub/definition-features-root",
    configResolved: {
      order: "pre",
      handler(this: void, config) {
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
    },
  } satisfies Plugin
}
