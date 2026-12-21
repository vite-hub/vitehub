import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

import type { IncomingMessage, Server, ServerResponse } from "node:http"

export async function tempDir(prefix = "vitehub-connections-", parent = tmpdir()): Promise<string> {
  if (parent !== tmpdir()) await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const file = join(root, relativePath)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  }
  catch (error) {
    return error
  }
  throw new Error("Expected the promise to reject.")
}

export interface TestHttpServer {
  close: () => Promise<void>
  origin: string
  server: Server
}

export async function startHttpServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
  autoClose = true,
): Promise<TestHttpServer> {
  const server = createServer((request, response) => {
    void handler(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Expected a local test listener")
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
  if (autoClose) onTestFinished(close)
  return { close, origin: `http://127.0.0.1:${address.port}`, server }
}
