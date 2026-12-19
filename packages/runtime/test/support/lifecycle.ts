import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, vi } from "vitest"

import type { RequestListener, Server } from "node:http"
import type { AddressInfo } from "node:net"

export function deferred() {
  let reject!: (error: unknown) => void
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    reject = rejectPromise
    resolve = resolvePromise
  })
  return { promise, reject, resolve }
}

export function useFakeTimers(options?: Parameters<typeof vi.useFakeTimers>[0]): void {
  vi.useFakeTimers(options)
  onTestFinished(() => {
    vi.useRealTimers()
  })
}

export function stubGlobal(name: string, value: unknown): void {
  vi.stubGlobal(name, value)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
}

export function stubEnv(name: string, value: string | undefined): void {
  vi.stubEnv(name, value)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
}

export function silenceConsole(method: "error" | "info" | "warn") {
  const spy = vi.spyOn(console, method).mockImplementation(() => {})
  onTestFinished(() => {
    spy.mockRestore()
  })
  return spy
}

export async function tempDir(prefix: string, parent = tmpdir()): Promise<string> {
  const dir = await mkdtemp(join(parent, prefix))
  onTestFinished(async () => {
    await rm(dir, { force: true, recursive: true })
  })
  return dir
}

export async function startHttpServer(listener: RequestListener): Promise<{ port: number, server: Server, url: string }> {
  const server = createServer(listener)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  })
  return { port, server, url: `http://127.0.0.1:${port}` }
}
