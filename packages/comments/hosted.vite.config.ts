import { rmSync } from "node:fs"
import { resolve } from "node:path"

import { browserTarget } from "@vite-hub/internal/package-exports"
import { defineConfig } from "vite"

import type { Plugin } from "vite"

import { overlayAliases, standaloneStyles, standaloneUI } from "./overlay.aliases.ts"

const root = import.meta.dirname
const outDir = resolve(root, "dist/hosted")
const editModule = resolve(root, "src/overlay/edit.ts")
const markerModule = resolve(root, "src/overlay/marker.ts")

export const hostedEntry = "hosted-comments.js"
export const hostedFrame = "hosted-comments/frame.js"
export const hostedTools = "hosted-comments/tools.js"

const hostedParts = {
  host: { input: "src/embed/host.ts", file: hostedEntry, split: false },
  frame: { input: "src/embed/frame.ts", file: hostedFrame, split: false },
  tools: { input: "src/embed/tools.ts", file: hostedTools, split: true },
}

const hostedToolStubs: Record<string, string> = {
  "\0hosted-tools:edit": "export function createInlineEdit() { return { start: async () => {}, finish: async () => {}, element: undefined } }",
  "\0hosted-tools:marker": [
    "export const markerTips = { marker: { label: 'Marker', key: 'B', width: 14 }, pen: { label: 'Pen', key: 'P', width: 3 }, arrow: { label: 'Arrow', key: 'A', width: 3 }, text: { label: 'Text', key: 'T', width: 20 } }",
    "export const markerColors = { pink: '#ec4899', amber: '#f59e0b', blue: '#2563eb', green: '#16a34a' }",
    "export function markerBox() { return undefined }",
    "export function startMarker() { return { strokes: () => [], undo() {}, commit() {}, freeze() {}, restyle() {}, remove() {} } }",
    "export async function captureMarked() { return undefined }",
  ].join("\n"),
  "\0hosted-tools:realtime": "export {}",
  "\0hosted-tools:screenshot": "export async function domToCanvas() { return undefined }",
}

function slimHostedTools(): Plugin {
  return {
    name: "vitehub-comments:slim-hosted-tools",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (this.environment?.name !== "tools") return
      if (source === "@vite-hub/realtime/client") return "\0hosted-tools:realtime"
      if (source === "modern-screenshot") return "\0hosted-tools:screenshot"
      if (!importer || (!source.endsWith("edit.ts") && !source.endsWith("marker.ts"))) return
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved?.id === editModule) return "\0hosted-tools:edit"
      if (resolved?.id === markerModule) return "\0hosted-tools:marker"
    },
    load(id) {
      return Object.hasOwn(hostedToolStubs, id) ? hostedToolStubs[id] : undefined
    },
  }
}

export default defineConfig({
  base: "./",
  configFile: false,
  define: {
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [slimHostedTools(), standaloneUI(), standaloneStyles()],
  resolve: { alias: overlayAliases, dedupe: ["vue"] },
  environments: Object.fromEntries(Object.entries(hostedParts).map(([name, { input, file, split }]) => [name, {
    consumer: "client",
    build: {
      emptyOutDir: false,
      minify: true,
      outDir,
      rolldownOptions: {
        input: resolve(root, input),
        preserveEntrySignatures: "exports-only",
        output: split
          ? { chunkFileNames: "hosted-comments/[name]-[hash].js", entryFileNames: file }
          : { codeSplitting: false, entryFileNames: file },
      },
      target: browserTarget,
    },
  }])),
  builder: {
    async buildApp(builder) {
      rmSync(outDir, { force: true, recursive: true })
      for (const name of Object.keys(hostedParts)) await builder.build(builder.environments[name]!)
    },
  },
})
