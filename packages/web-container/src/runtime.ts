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
