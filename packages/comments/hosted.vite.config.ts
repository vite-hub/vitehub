import { rmSync } from "node:fs"
import { resolve } from "node:path"

import { browserTarget } from "@vite-hub/internal/package-exports"
import { defineConfig } from "vite"

import type { Plugin } from "vite"

import { overlayAliases, standaloneStyles, standaloneUI } from "./overlay.aliases.ts"

const root = import.meta.dirname
const outDir = resolve(root, "dist/hosted")
const editModule = resolve(root, "src/overlay/edit.ts")
const roomsModule = resolve(root, "src/overlay/rooms.ts")
const markerModule = resolve(root, "src/overlay/marker.ts")

export const hostedEntry = "hosted-comments.js"
export const hostedFrame = "hosted-comments/frame.js"
export const hostedTools = "hosted-comments/tools.js"

const hostedParts = {
  host: { input: "src/embed/host.ts", file: hostedEntry },
  frame: { input: "src/embed/frame.ts", file: hostedFrame },
  tools: { input: "src/embed/tools.ts", file: hostedTools },
}

const hostedToolStubs: Record<string, string> = {
  "\0hosted-tools:edit": "export function createInlineEdit() { return { start: async () => {}, finish: async () => {}, element: undefined } }",
  "\0hosted-tools:marker": [
    "export const markerAvailable = false",
    "export const markerTips = { marker: { label: 'Marker', key: 'B', width: 14 }, pen: { label: 'Pen', key: 'P', width: 3 }, arrow: { label: 'Arrow', key: 'A', width: 3 }, text: { label: 'Text', key: 'T', width: 20 } }",
    "export const markerColors = { pink: '#ec4899', amber: '#f59e0b', blue: '#2563eb', green: '#16a34a' }",
    "export function markerBox() { return undefined }",
    "export function startMarker() { return { strokes: () => [], undo() {}, commit() {}, freeze() {}, restyle() {}, remove() {} } }",
    "export async function captureMarked() { return undefined }",
  ].join("\n"),
  "\0hosted-tools:realtime": "export const roomsAvailable = false; export async function loadRealtime() { return undefined }",
  "\0hosted-tools:screenshot": "export async function domToCanvas() { return undefined }",
}

function slimHostedTools(): Plugin {
  return {
    name: "vitehub-comments:slim-hosted-tools",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (this.environment?.name !== "tools") return
      if (source === "modern-screenshot") return "\0hosted-tools:screenshot"
      if (!importer || (!source.endsWith("edit.ts") && !source.endsWith("marker.ts") && !source.endsWith("rooms.ts"))) return
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved?.id === editModule) return "\0hosted-tools:edit"
      if (resolved?.id === roomsModule) return "\0hosted-tools:realtime"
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
    __VITEHUB_HOSTED_COMMENTS__: "true",
    __VUE_OPTIONS_API__: "false",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [slimHostedTools(), standaloneUI(), standaloneStyles()],
  resolve: { alias: overlayAliases, dedupe: ["vue"] },
  environments: Object.fromEntries(Object.entries(hostedParts).map(([name, { input, file }]) => [name, {
    consumer: "client",
    build: {
      emptyOutDir: false,
      minify: true,
      outDir,
      rolldownOptions: {
        input: resolve(root, input),
        preserveEntrySignatures: "exports-only",
        output: { codeSplitting: false, entryFileNames: file },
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
