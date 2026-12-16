import type { FileSystemAPI, FileSystemTree } from "@webcontainer/api"

/** A process that a runtime spawned. */
export interface WebContainerRuntimeProcess {
  output: ReadableStream<string>
  input: WritableStream<string>
  exit: Promise<number>
  kill: () => void
}

/** A booted container, as `bootWebContainer()` uses it. */
export interface WebContainerRuntimeContainer {
  fs: FileSystemAPI
  /** Writes a tree of files into the working directory. */
  mount: (tree: FileSystemTree) => Promise<void>
  /** Writes a binary snapshot into the working directory. */
  mountSnapshot: (snapshot: Uint8Array | ArrayBuffer) => Promise<void>
  /** Runs JavaScript first in every HTML page of the preview. */
  setPreviewScript: (script: string) => Promise<void>
  spawn: (file: string, args: string[], options?: { cwd?: string, env?: Record<string, string> }) => Promise<WebContainerRuntimeProcess>
  export: (path: string, options: { excludes?: string[], includes?: string[] }) => Promise<Uint8Array>
  onServerReady: (listener: (port: number, url: string) => void) => () => void
  onError: (listener: (error: { message: string }) => void) => () => void
  teardown: () => void
}

/** A way to run a container in the page. `bootWebContainer({ runtime })` boots it, and StackBlitz is the default. */
export interface WebContainerRuntime {
  boot: (options: { coep: "credentialless" | "require-corp", workdirName?: string }) => Promise<WebContainerRuntimeContainer>
}

/** The StackBlitz runtime. `@webcontainer/api` loads when the container boots, not before. */
export const stackBlitzRuntime: WebContainerRuntime = {
  async boot(options) {
    const { WebContainer } = await import("@webcontainer/api")
    const container = await WebContainer.boot(options)
    return {
      fs: container.fs,
      mount: async tree => await container.mount(tree),
      mountSnapshot: async snapshot => await container.mount(snapshot),
      setPreviewScript: async script => await container.setPreviewScript(script),
      spawn: async (...args) => await container.spawn(...args),
      export: async (path, exportOptions) => await container.export(path, { ...exportOptions, format: "binary" }),
      onServerReady: listener => container.on("server-ready", listener),
      onError: listener => container.on("error", listener),
      teardown: () => container.teardown(),
    }
  },
}
