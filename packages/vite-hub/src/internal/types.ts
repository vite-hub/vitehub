import { existsSync } from "node:fs"
import { readdir, realpath, rm, stat } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"

import {
  resolveViteHubProjectRoot,
  VITEHUB_NITRO_CONFIG_CONTEXT,
  VITEHUB_SERVER_DIRS,
  viteHubGeneratedOwner,
  viteHubNestedGeneratedOwners,
} from "@vite-hub/internal/build/vite"
import { typeModuleSpecifier, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { discoverOperationModules } from "@vite-hub/internal/operations-vite"
import { prepareSourceGeneration } from "@vite-hub/source/vite"

import type { ViteHubCliContributingPlugin } from "@vite-hub/internal/cli"
import type { Plugin } from "vite"

const viteHubTypesEntry = ".vitehub/types.d.ts"

function isRetainedSourceDirectory(name: string): boolean {
  return name === "node_modules"
    || name === "sources"
    || name === "runtime-sources"
    || name.endsWith("-generations")
    || name.endsWith("-sources")
}

interface ViteHubTypesOptions {
  serverDirs?: readonly string[]
  additionalProjectRoots?: string[]
  projectRoot: string
}

interface ViteHubTypesPluginOptions {
  additionalProjectRoots?: string[]
  disabledTypeFiles?: string[]
  prepareSources?: (options: { projectRoot: string; serverDirs?: string[] }) => Promise<unknown>
}

interface ViteHubPluginConfig {
  root?: string
  [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean
  [VITEHUB_SERVER_DIRS]?: string[]
}

function errorCode(error: unknown): string | undefined {
  if (error === null || (typeof error !== "object" && typeof error !== "function")) return
  try {
    const code = Reflect.get(error, "code")
    return typeof code === "string" ? code : undefined
  }
  catch {
    return
  }
}

function isUnresolvableDirectory(error: unknown): boolean {
  return ["ELOOP", "ENOENT"].includes(errorCode(error) ?? "")
}

function isSharedOrOwnedDirectory(name: string): boolean {
  return name === "data" || viteHubNestedGeneratedOwners.some(owner => owner === name)
}

async function collectGeneratedTypeFiles(
  directory: string,
  root = directory,
  visitedDirectories = new Set<string>(),
): Promise<string[]> {
  const realDirectory = await realpath(directory).catch((error) => {
    if (isUnresolvableDirectory(error)) return undefined
    throw error
  })
  if (!realDirectory || visitedDirectories.has(realDirectory)) return []

  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  }
  catch (error) {
    if (errorCode(error) === "ENOENT") return []
    throw error
  }
  visitedDirectories.add(realDirectory)

  const files: string[] = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    const isDirectory = entry.isDirectory() || (entry.isSymbolicLink() && await stat(path).then(value => value.isDirectory()).catch((error) => {
      if (isUnresolvableDirectory(error)) return false
      throw error
    }))
    if (isDirectory && !(directory === root && isSharedOrOwnedDirectory(entry.name)) && !isRetainedSourceDirectory(entry.name)) {
      for (const file of await collectGeneratedTypeFiles(path, root, visitedDirectories)) files.push(file)
    }
    else if (entry.isFile() && entry.name.endsWith(".d.ts")) {
      const generatedPath = relative(root, path).replaceAll("\\", "/")
      if (generatedPath !== "types.d.ts") files.push(generatedPath)
    }
  }
  return files
}

function consoleOperationTypes(options: ViteHubTypesOptions, typesFile: string) {
  if (!existsSync(join(options.projectRoot, "console"))) return ""
  const operations = discoverOperationModules(options.serverDirs ?? [resolve(options.projectRoot, "server")])
  const entries = operations.flatMap(({ module, path }) => path?.includes("/")
    ? [`    ${JSON.stringify(path.replace("/", "."))}: typeof import(${JSON.stringify(typeModuleSpecifier(typesFile, module))}).default`]
    : [])
  if (!entries.length) return ""
  return ["declare global {", "  interface ViteHubConsoleOperations {", ...entries, "  }", "}", ""].join("\n")
}

async function writeViteHubTypes(options: ViteHubTypesOptions): Promise<void> {
  const directory = resolve(options.projectRoot, ".vitehub")
  const roots = [options.projectRoot, ...(options.additionalProjectRoots ?? []).map(root => resolve(options.projectRoot, root))]
  const files = [...new Set((await Promise.all(roots.map(async root => {
    const generatedDirectory = resolve(root, ".vitehub")
    return (await collectGeneratedTypeFiles(generatedDirectory)).map(file => relative(directory, join(generatedDirectory, file)).replaceAll("\\", "/"))
  }))).flat())].sort()
  const references = files.map(file => `/// <reference path="${isAbsolute(file) ? file : `./${file}`}" />`).join("\n")
  const typesFile = resolve(options.projectRoot, viteHubTypesEntry)
  await writeFileIfChanged(
    typesFile,
    `${references}${references ? "\n\n" : ""}${consoleOperationTypes(options, typesFile)}export {}\n`,
  )
}

export function viteHubTypesPlugin(options: ViteHubTypesPluginOptions = {}): Plugin &
  ViteHubCliContributingPlugin & {
    api: {
      prepareTypes: typeof writeViteHubTypes
      setPrepareSources: (prepareSources: ViteHubTypesPluginOptions["prepareSources"]) => void
    }
  } {
  let projectRoot: string | undefined
  let vitest = false
  let additionalProjectRoots = options.additionalProjectRoots
  let prepareSources = options.prepareSources
  let serverDirs: string[] | undefined
  let buildStartRun: Promise<void> | undefined
  let buildEndRun: Promise<void> | undefined
  let sourcesPreparedInPass = false
  let expectedEnvironments = 0
  const completedEnvironments = new Set<string>()
  function resetPass() {
    buildStartRun = undefined
    buildEndRun = undefined
    sourcesPreparedInPass = false
    completedEnvironments.clear()
  }

  const prepareTypes: typeof writeViteHubTypes = async (typesOptions) => {
    if (vitest) return
    await Promise.all((options.disabledTypeFiles ?? []).map(file => rm(resolve(typesOptions.projectRoot, ".vitehub", file), { force: true })))
    await writeViteHubTypes({ serverDirs, ...typesOptions })
  }

  return {
    name: "vite-hub/types",
    enforce: "post",
    api: {
      prepareTypes,
      setPrepareSources(nextPrepareSources) {
        prepareSources = nextPrepareSources
      },
    },
    config(config) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      // SAFETY: Vite passes the mutable user config object, which this plugin augments through ViteHub's shared symbols.
      const viteConfig = config as ViteHubPluginConfig
      if (viteConfig[VITEHUB_NITRO_CONFIG_CONTEXT]) return
      const viteRoot = viteConfig.root || process.cwd()
      projectRoot = resolveViteHubProjectRoot(viteRoot)
      additionalProjectRoots = options.additionalProjectRoots?.map(root => resolve(viteRoot, root))
      serverDirs = viteConfig[VITEHUB_SERVER_DIRS]
    },
    async configResolved(config) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      projectRoot = resolveViteHubProjectRoot(config.root)
      additionalProjectRoots = options.additionalProjectRoots?.map(root => resolve(config.root, root))
      // SAFETY: Vite's resolved config retains the ViteHub symbols added during the config hook.
      serverDirs = (config as ViteHubPluginConfig)[VITEHUB_SERVER_DIRS]
      resetPass()
      expectedEnvironments = config.command === "build" && config.environments ? Object.keys(config.environments).length : 0
      await prepareTypes({ additionalProjectRoots, projectRoot })
    },
    watchChange: resetPass,
    async buildStart() {
      if (!projectRoot) return
      if (buildStartRun) return await buildStartRun
      const root = projectRoot
      buildStartRun = (async () => {
        if (prepareSources) {
          await prepareSources({ projectRoot: root, serverDirs })
          sourcesPreparedInPass = true
        }
        await prepareTypes({ additionalProjectRoots, projectRoot: root })
      })().catch((error) => {
        buildStartRun = undefined
        throw error
      })
      return await buildStartRun
    },
    async buildEnd() {
      if (!projectRoot) return
      const envName = this?.environment?.name
      if (envName && expectedEnvironments > 1) {
        completedEnvironments.add(envName)
        if (completedEnvironments.size < expectedEnvironments) return
      }
      if (buildEndRun) return await buildEndRun
      const root = projectRoot
      buildEndRun = (async () => {
        if (prepareSources && !sourcesPreparedInPass) await prepareSources({ projectRoot: root, serverDirs })
        await prepareTypes({ additionalProjectRoots, projectRoot: root })
      })().catch((error) => {
        buildEndRun = undefined
        throw error
      })
      return await buildEndRun
    },
    vitehub: {
      cli: {
        namespaces: [{
          description: "Generate ViteHub TypeScript declarations.",
          features: [{
            description: "Prepare generated declarations for editors and type checking.",
            name: "prepare",
            async run(_args, context) {
              const root = projectRoot || resolveViteHubProjectRoot(context.rootDir)
              if (prepareSources) await prepareSources({ projectRoot: root, serverDirs })
              else await prepareSourceGeneration({ importBase: "vite-hub/source", projectRoot: root, serverDirs })
              await prepareTypes({ additionalProjectRoots, projectRoot: root })
              context.stdout.write(`types: prepared ${viteHubTypesEntry}\n`)
            },
            usage: "vitehub types prepare",
          }],
          name: "types",
        }],
      },
    },
  }
}
