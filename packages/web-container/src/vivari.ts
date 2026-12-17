/**
 * The Vivari runtime for `bootWebContainer({ runtime: vivari() })`.
 *
 * The runtime imports Vivari from the files of `prepareVivariAssets()` (`@vite-hub/web-container/vivari-assets`) on
 * the page origin, so an app that uses only StackBlitz never loads Vivari, and an app that uses Vivari never loads
 * `@webcontainer/api`. `@vivari/core` is a type import here.
 *
 * It maps the `WebContainerRuntime` contract to Vivari:
 * - Relative paths are relative to `/home/<workdirName>`. Symlinks of a mounted tree are made after the files, by a
 *   Node script in the container, because Vivari's mount writes files only.
 * - Snapshots use the msgpack format of `container.export()`. Export skips `node_modules` and `.git`, takes folder
 *   names in `excludes`, and has no `includes`.
 * - The preview script and a `document.cookie` shim go into Cache Storage, and the service worker of the assets puts
 *   them in every preview page. Each `document.cookie` write of a preview page calls a function on this page, which
 *   gives the cookie to the jar of the port in Vivari's kernel. The kernel gets it before any later request of that
 *   page, so the next request carries it.
 * - WebSocket and server-sent event frames go to every same-origin frame of this page, as Vivari's `attachPreview()`
 *   does for one frame.
 */
import type { FileSystemAPI, FileSystemTree } from "@webcontainer/api"
import type { Vivari, FileSystemTree as VivariFileSystemTree } from "@vivari/core"

import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"
import type { WebContainerRuntime, WebContainerRuntimeContainer, WebContainerRuntimeProcess } from "./runtime.ts"
import type { SnapshotTree } from "./tree.ts"

export interface VivariRuntimeOptions {
  /**
   * The URL folder of the files of `prepareVivariAssets()`. Use the same `base` in both.
   * @default "/__vitehub/vivari/"
   */
  base?: string
  /**
   * The `Document-Isolation-Policy` that the page sends, if it uses one in place of COOP and COEP. Vivari gives the
   * same policy to the preview pages, so the page can reach them. Left out, Vivari reads it from the page response.
   */
  documentIsolationPolicy?: "isolate-and-require-corp" | "isolate-and-credentialless" | "none"
  /**
   * Where the container's requests to `*.localhost` names go: `"vm"` to its own servers, `"host"` to the browser's
   * network. A page served on a `*.localhost` name needs `"host"` for its servers to reach the page's origin.
   * @default "vm"
   */
  localhostSubdomains?: "vm" | "host"
}

interface VivariEntry {
  Vivari: typeof Vivari
  serviceWorkerUrl: string
  previewScriptUrl: string
  cacheName: string
}

interface VivariPage {
  location: { href: string, origin: string }
  frames: { length: number, [index: number]: { postMessage: (message: unknown, origin: string) => void } | undefined }
  caches: { open: (name: string) => Promise<{ put: (url: string, response: Response) => Promise<void> }> }
}

const vivariCookieHook = "__vitehubVivariCookie"

const cookieShim = `(() => {
  const match = /^\\/preview\\/(\\d+)(?=\\/|$)/.exec(location.pathname)
  const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")
  if (!match || !cookie || !cookie.get || !cookie.set) return
  const port = Number(match[1])
  const hook = () => {
    for (let frame = window; ; frame = frame.parent) {
      try {
        const write = frame[${JSON.stringify(vivariCookieHook)}]
        if (typeof write === "function") return write
      }
      catch {}
      if (frame === frame.parent) return undefined
    }
  }
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get() { return cookie.get.call(document) },
    set(value) {
      cookie.set.call(document, value)
      hook()?.(port, String(value), location.pathname.replace(/^\\/preview\\/\\d+(?=\\/|$)/, "") || "/")
    },
  })
})();
`

function isVivariEntry(value: unknown): value is VivariEntry {
  return typeof value === "object" && value !== null
    && "Vivari" in value && typeof value.Vivari === "function"
    && "serviceWorkerUrl" in value && typeof value.serviceWorkerUrl === "string"
    && "previewScriptUrl" in value && typeof value.previewScriptUrl === "string"
    && "cacheName" in value && typeof value.cacheName === "string"
}

function unsupported(detail: string): Error {
  return webContainerErrorDiagnostics.WEB_CONTAINER_VIVARI_UNSUPPORTED({ detail })
}

/** Runs the container with Vivari. Serve the files of `prepareVivariAssets()` on the page origin first. */
export function vivari(options: VivariRuntimeOptions = {}): WebContainerRuntime {
  const base = `/${(options.base ?? "/__vitehub/vivari/").replace(/^\/+|\/+$/g, "")}/`.replace(/^\/\/$/, "/")
  return {
    async boot({ workdirName }) {
      // SAFETY: vivari() runs in a browser page, and the package types build without the DOM lib.
      const page = globalThis as unknown as VivariPage
      const loaded: unknown = await import(/* @vite-ignore */ new URL(`${base}vivari.js`, page.location.href).href)
      if (!isVivariEntry(loaded)) throw unsupported(`${base}vivari.js is not the entry of prepareVivariAssets().`)
      const entry = loaded
      const vm = await entry.Vivari.boot({
        serviceWorkerUrl: entry.serviceWorkerUrl,
        depCache: false,
        ...options.documentIsolationPolicy && { documentIsolationPolicy: options.documentIsolationPolicy },
        ...options.localhostSubdomains && { localhostSubdomains: options.localhostSubdomains },
      })
      const workdir = `/home/${workdirName ?? "project"}`
      const resolve = (path: string) => {
        const parts: string[] = path.startsWith("/") ? [] : workdir.split("/").filter(Boolean)
        for (const part of path.split("/")) {
          if (part === "..") parts.pop()
          else if (part && part !== ".") parts.push(part)
        }
        return `/${parts.join("/")}`
      }
      const relative = (path: string) => path === workdir ? "" : path.startsWith(`${workdir}/`) ? path.slice(workdir.length + 1) : path

      async function writePreviewScript(script: string) {
        const cache = await page.caches.open(entry.cacheName)
        await cache.put(entry.previewScriptUrl, new Response(`${cookieShim}${script}`, { headers: { "content-type": "text/javascript; charset=utf-8" } }))
      }
      await writePreviewScript("")
      await vm.fs.mkdir(workdir, { recursive: true })

      Reflect.set(globalThis, vivariCookieHook, (port: number, line: string, path: string) => {
        const channel = new MessageChannel()
        vm.internal.post("vv-http", { req: { port, cookieWrites: [[line, path]] } }, [channel.port2])
        channel.port1.close()
      })
      const relay = (type: "vv-ws" | "vv-sse") => vm.internal.on(type, (message) => {
        const frame: unknown = Reflect.get(message, "msg")
        if (typeof frame !== "object" || frame === null) return
        for (let index = 0; index < page.frames.length; index++) page.frames[index]?.postMessage({ ...frame, type, dir: "in" }, page.location.origin)
      })
      const relays = [relay("vv-ws"), relay("vv-sse")]

      async function mount(tree: VivariFileSystemTree, links: [string, string][]) {
        await vm.mount(tree, { mountPoint: workdir })
        if (!links.length) return
        await vm.fs.mkdir("/tmp", { recursive: true })
        await vm.fs.writeFile("/tmp/vitehub-links.cjs", [
          "const fs = require(\"node:fs\")",
          "const path = require(\"node:path\")",
          `for (const [file, target] of ${JSON.stringify(links)}) {`,
          "  fs.mkdirSync(path.dirname(file), { recursive: true })",
          "  fs.rmSync(file, { force: true })",
          "  fs.symlinkSync(target, file)",
          "}",
        ].join("\n"))
        const process = await vm.spawn("node", ["/tmp/vitehub-links.cjs"], { cwd: workdir })
        const output = process.output.text()
        const code = await process.exit
        if (code !== 0) throw unsupported(`Making the symlinks of the files exited with code ${code}: ${(await output).slice(-1000)}`)
      }

      // SAFETY: each method keeps the contract of the StackBlitz FileSystemAPI overload it implements.
      const fs = {
        readFile: async (path: string, encoding?: string | null) => encoding ? await vm.fs.readFile(resolve(path), "utf8") : await vm.fs.readFile(resolve(path)),
        writeFile: async (path: string, data: string | Uint8Array) => await vm.fs.writeFile(resolve(path), data),
        readdir: async (path: string, options?: string | { encoding?: string | null, withFileTypes?: boolean } | null) => {
          const encoding = typeof options === "string" ? options : options?.encoding
          const name = (value: string) => encoding === "buffer" ? new TextEncoder().encode(value) : value
          const entries = await vm.fs.readdir(resolve(path), { withFileTypes: true })
          if (typeof options !== "object" || !options?.withFileTypes) return entries.map(entry => name(entry.name))
          return entries.map(entry => ({ name: name(entry.name), isDirectory: () => entry.isDirectory(), isFile: () => entry.isFile() }))
        },
        mkdir: async (path: string, options?: { recursive?: boolean }) => {
          await vm.fs.mkdir(resolve(path), options)
          return options?.recursive ? resolve(path) : undefined
        },
        rm: async (path: string, options?: { force?: boolean, recursive?: boolean }) => await vm.fs.rm(resolve(path), options),
        rename: async (from: string, to: string) => await vm.fs.rename(resolve(from), resolve(to)),
        watch: (path: string, ...rest: unknown[]) => {
          const listener = rest.find(value => typeof value === "function")
          const options = rest.find(value => typeof value === "object" && value !== null)
          const recursive = typeof options === "object" && options !== null && "recursive" in options && options.recursive === true
          return vm.fs.watch(resolve(path), { recursive }, (event) => {
            if (typeof listener === "function") listener(event.kind, relative(event.path))
          })
        },
      } as unknown as FileSystemAPI

      const container: WebContainerRuntimeContainer = {
        fs,
        async mount(tree) {
          const links: [string, string][] = []
          await mount(fromFileSystemTree(tree, "", links), links)
        },
        async mountSnapshot(snapshot) {
          const { decode } = await import("@msgpack/msgpack")
          const decoded: unknown = decode(snapshot)
          const root = typeof decoded === "object" && decoded !== null ? Reflect.get(decoded, "d") : undefined
          if (typeof root !== "object" || root === null) throw unsupported("The snapshot is not in the format of container.export().")
          // SAFETY: the msgpack of container.export() and createNodeModulesSnapshot() holds a SnapshotTree under `d`.
          await mount(fromSnapshotTree(root as SnapshotTree), [])
        },
        setPreviewScript: writePreviewScript,
        async spawn(file, args, spawnOptions = {}) {
          const process = await vm.spawn(file, args, { cwd: resolve(spawnOptions.cwd ?? "."), env: spawnOptions.env })
          // SAFETY: Vivari's OutputStream is a ReadableStream<string>. Only the type of its async iterator differs.
          return process as unknown as WebContainerRuntimeProcess
        },
        async export(path, { excludes = [], includes = [] }) {
          if (includes.length) throw unsupported("Vivari export has no includes. Leave out includes.")
          const glob = excludes.find(name => /[/*?[\]{}!]/.test(name))
          if (glob !== undefined) throw unsupported(`Vivari export excludes folder names only, not "${glob}".`)
          const result = await vm.export(resolve(path), { exclude: excludes })
          if (result.truncated) throw unsupported(`Vivari stopped the export of ${path} at its size limit. Export a smaller folder.`)
          const tree: SnapshotTree = {}
          for (const file of result.files) {
            const parts = file.path.split("/").filter(Boolean)
            const name = parts.pop()
            if (!name) continue
            let folder = tree
            for (const part of parts) {
              const node = folder[part] ??= { d: {} }
              if ("d" in node) folder = node.d
            }
            folder[name] = { f: { c: file.contents } }
          }
          const { encode } = await import("@msgpack/msgpack")
          return encode({ d: tree })
        },
        onServerReady: listener => vm.on("server-ready", (port, url) => listener(port, new URL(url, page.location.href).href)),
        onError: listener => vm.on("error", error => listener({ message: error.message })),
        teardown() {
          for (const off of relays) off()
          Reflect.deleteProperty(globalThis, vivariCookieHook)
          vm.teardown()
        },
      }
      return container
    },
  }
}

function fromFileSystemTree(tree: FileSystemTree, prefix: string, links: [string, string][]): VivariFileSystemTree {
  const result: VivariFileSystemTree = {}
  for (const [name, node] of Object.entries(tree)) {
    const path = prefix ? `${prefix}/${name}` : name
    if ("directory" in node) result[name] = { directory: fromFileSystemTree(node.directory, path, links) }
    else if ("symlink" in node.file) links.push([path, node.file.symlink])
    else result[name] = { file: { contents: node.file.contents } }
  }
  return result
}

function fromSnapshotTree(tree: SnapshotTree): VivariFileSystemTree {
  const result: VivariFileSystemTree = {}
  for (const [name, node] of Object.entries(tree)) result[name] = "d" in node ? { directory: fromSnapshotTree(node.d) } : { file: { contents: node.f.c } }
  return result
}
