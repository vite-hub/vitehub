/**
 * Finds Nuxt layer directories for Vite configs that Nuxt does not load.
 * The worker uses the default Nuxt prepare environment without changing the Vite process environment.
 * It reads config files, but does not initialize Nuxt or its modules.
 */
import { Worker } from "node:worker_threads"

import { resolveNuxtNitroScanDirs, resolveNuxtServerDirs, resolveViteHubProjectRoot, VITEHUB_NITRO_SCAN_DIRS, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"

import { hasConfig, resolveNuxtKitUrl } from "./cli-config.ts"

import type { NuxtServerDirOptions } from "@vite-hub/internal/build/vite"
import type { Plugin } from "vite"

const configWorker = new URL(`data:text/javascript,${encodeURIComponent(`
  import { parentPort, workerData } from "node:worker_threads"

  const { loadNuxtConfig } = await import(workerData.kitUrl)
  const directoryOptions = ({ rootDir, srcDir, serverDir }) => ({ rootDir, srcDir, serverDir })
  const options = await loadNuxtConfig({ cwd: workerData.root, envName: "production" })
  parentPort.postMessage({
    ...directoryOptions(options),
    nitro: options.nitro && (({ rootDir, serverDir, scanDirs }) => ({ rootDir, serverDir, scanDirs }))(options.nitro),
    _layers: options._layers?.map(({ cwd, config }) => ({ cwd, config: config && directoryOptions(config) })),
  })
`)}`)

async function loadNuxtDirectoryOptions(root: string) {
  const worker = new Worker(configWorker, {
    env: { ...process.env, NODE_ENV: "production" },
    workerData: { root, kitUrl: resolveNuxtKitUrl(root) },
  })
  try {
    return await new Promise<NuxtServerDirOptions & { nitro?: Record<string, unknown> }>((resolve, reject) => {
      worker.once("message", resolve)
      worker.once("error", reject)
      worker.once("exit", code => reject(new Error(`Nuxt config worker exited before resolving layers (code ${code}).`)))
    })
  }
  finally {
    await worker.terminate()
  }
}

export function nuxtLayersPlugin(): Plugin {
  return {
    name: "vite-hub/nuxt-layers",
    enforce: "pre",
    config: {
      order: "pre",
      async handler(config) {
        if (Reflect.get(config, VITEHUB_PROJECT_ROOT) || Reflect.get(config, VITEHUB_SERVER_DIRS)) return
        const root = resolveViteHubProjectRoot(config.root ?? process.cwd())
        if (!hasConfig(root, "nuxt")) return
        const options = await loadNuxtDirectoryOptions(root)
        const serverDirs = resolveNuxtServerDirs(options)
        if (serverDirs) Reflect.set(config, VITEHUB_SERVER_DIRS, serverDirs)
        const nitroScanDirs = resolveNuxtNitroScanDirs(options)
        if (nitroScanDirs) Reflect.set(config, VITEHUB_NITRO_SCAN_DIRS, nitroScanDirs)
      },
    },
  }
}
