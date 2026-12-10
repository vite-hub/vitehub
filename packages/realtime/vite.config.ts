import { defineConfig } from "vite-plus"

import { browserTarget, normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports"

const browserLib0VirtualModules: Record<string, string> = {
  "\0vitehub-lib0-environment": [
    "export const isNode = false",
    "export const isBrowser = true",
    "export const isMac = typeof navigator !== \"undefined\" && /Mac/.test(navigator.platform)",
    "export const production = true",
    "export const supportsColor = false",
    "export const hasParam = () => false",
    "export const getParam = (_name, defaultVal) => defaultVal",
    "export const getVariable = () => null",
    "export const getConf = () => null",
    "export const hasConf = () => false",
  ].join("\n"),
  "\0vitehub-lib0-logging": [
    "export const BOLD = Symbol()",
    "export const UNBOLD = Symbol()",
    "export const BLUE = Symbol()",
    "export const GREY = Symbol()",
    "export const GREEN = Symbol()",
    "export const RED = Symbol()",
    "export const PURPLE = Symbol()",
    "export const ORANGE = Symbol()",
    "export const UNCOLOR = Symbol()",
    "const strip = args => args.filter(arg => typeof arg !== \"symbol\")",
    "export const print = (...args) => console.log(...strip(args))",
    "export const warn = (...args) => console.warn(...strip(args))",
    "export const printError = err => console.error(err)",
    "export const group = (...args) => console.group(...strip(args))",
    "export const groupCollapsed = (...args) => console.groupCollapsed(...strip(args))",
    "export const groupEnd = () => console.groupEnd()",
    "export const createModuleLogger = moduleName => (...args) => print(`[${moduleName}] `, ...args)",
  ].join("\n"),
  "\0vitehub-lib0-broadcastchannel": [
    "export const subscribe = (_room, handler) => handler",
    "export const unsubscribe = () => false",
    "export const publish = () => {}",
  ].join("\n"),
}

function browserLib0Shims() {
  return {
    name: "vitehub-realtime-browser-lib0-shims",
    resolveId(id: string, importer?: string) {
      const fromLib0 = typeof importer === "string" && /[\\/]lib0[\\/]/.test(importer)
      if (id === "lib0/environment" || (fromLib0 && (id === "./environment.js" || id === "./environment"))) {
        return "\0vitehub-lib0-environment"
      }
      if (id === "lib0/logging" || (fromLib0 && (id === "./logging.js" || id === "./logging"))) {
        return "\0vitehub-lib0-logging"
      }
      if (id === "lib0/broadcastchannel" || (fromLib0 && (id === "./broadcastchannel.js" || id === "./broadcastchannel"))) {
        return "\0vitehub-lib0-broadcastchannel"
      }
      return null
    },
    load(id: string) {
      return Object.hasOwn(browserLib0VirtualModules, id) ? browserLib0VirtualModules[id] : null
    },
  }
}

export default defineConfig({
  pack: [
    {
      ...packDefaults,
      deps: {
        alwaysBundle: [/^@tiptap\/(?:extension-collaboration|y-tiptap)/, /^@vite-hub\/internal/],
        neverBundle: [/^#vitehub\/realtime\//, "vite", /^prosemirror-(?:model|state|transform|view)$/],
        onlyBundle: false,
      },
      entry: [
        "src/agent.ts",
        "src/bus.ts",
        "src/capabilities.ts",
        "src/client.ts",
        "src/client/notices.ts",
        "src/durability.ts",
        "src/editor.ts",
        "src/index.ts",
        "src/internal/runtime/unavailable.ts",
        "src/internal/server.ts",
        "src/server.ts",
        "src/vite.ts",
        "src/vue.ts",
      ],
      exports: {
        ...packDefaults.exports,
        customExports: exports => ({
          ...normalizePackageExports(exports),
          "./client/browser.js": { types: "./dist/client.d.ts", default: "./dist/client/browser.js" },
        }),
      },
    },
    {
      deps: { alwaysBundle: [/./], onlyBundle: false },
      dts: false,
      entry: { "client/browser": "src/client.ts" },
      minify: true,
      outExtensions: () => ({ js: ".js" }),
      platform: "browser",
      plugins: [browserLib0Shims()],
      target: browserTarget,
      tsconfig: "tsconfig.build.json",
    },
  ],
})
