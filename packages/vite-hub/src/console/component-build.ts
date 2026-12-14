/*
 * Compile a plugin browser export or a local Vue page without running the app's Vite plugins a second time.
 * The ESM factory takes the Console's Vue namespace. Only local pages need Vue in the app to compile their SFCs.
 */
import { resolve } from "node:path"
import { findPluginVuePackage, importPackage } from "@vite-hub/internal/host-packages"
import { build, normalizePath } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { consoleViewerMaxBytes, type ConsoleViewerBundle } from "./runtime/definitions.ts"

import type { Plugin } from "vite"

async function hostVuePlugin(root: string, page: string): Promise<Plugin> {
  const packageJson = await findPluginVuePackage(root)
  const factory = packageJson && (await importPackage(packageJson)).default
  if (typeof factory !== "function") throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_APP_VUE_PLUGIN_MISSING({ file: page })
  // SAFETY: the default export of `@vitejs/plugin-vue` is its plugin factory, and the check above proves it is a function.
  return (factory as () => Plugin)()
}

export async function buildConsoleViewer(root: string, section: string, entry: string, page?: string): Promise<ConsoleViewerBundle> {
  const input = normalizePath(resolve(root, ".vitehub-console-viewer.js"))
  const result = await build({
    root,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "error",
    plugins: [page ? await hostVuePlugin(root, page) : undefined, {
      name: "vitehub-console-viewer",
      resolveId(id) {
        if (id === input) return input
      },
      load(id) {
        if (id === input) return `export { default } from ${JSON.stringify(page ?? entry)}`
      },
    }],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      lib: { entry: input, formats: ["iife"], name: "viewer", fileName: "viewer" },
      rolldownOptions: {
        external: ["vue"],
        output: { exports: "default", globals: { vue: "Vue" }, codeSplitting: false },
      },
    },
  })
  const buildResult = Array.isArray(result) ? result[0] : result
  const files = buildResult && "output" in buildResult ? buildResult.output : []
  const script = files.find(file => file.type === "chunk")
  const style = files.find(file => file.type === "asset" && file.fileName.endsWith(".css"))
  if (script?.type !== "chunk" || files.length !== (style ? 2 : 1)) {
    throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_COMPONENTS_INVALID({ entry })
  }
  const css = style?.type === "asset" ? String(style.source) : ""
  const code = `export default function (Vue) {\n${script.code}\nreturn viewer\n}`
  if (Buffer.byteLength(code) + Buffer.byteLength(css) > consoleViewerMaxBytes) {
    throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_COMPONENTS_INVALID({ entry })
  }
  return { section, entry, code, css }
}
