import { EventEmitter } from "node:events"

import { vi } from "vitest"

import type { ShutdownApp, ShutdownRuntime, ShutdownSignal } from "../../src/internal/shutdown.ts"

export const nextTimer = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

export function createShutdownHarness(
  env: Record<string, string | undefined> = {},
  onExit?: (code: number) => void,
) {
  const emitter = new EventEmitter()
  const exit = vi.fn<(code: number) => void>(onExit)
  const runtime: ShutdownRuntime = {
    env,
    exit,
    listeners: signal => emitter.listeners(signal),
    off: (signal, listener) => emitter.off(signal, listener),
    on: (signal, listener) => emitter.on(signal, listener),
    release: { name: "node" },
  }
  const closeHooks: (() => unknown)[] = []
  const app: ShutdownApp = { hooks: { hook: (_name, callback) => closeHooks.push(callback) } }
  const close = async () => {
    for (const hook of closeHooks) await hook()
  }
  const addServerShutdown = (closeServer: (signal: ShutdownSignal) => unknown) => {
    async function gracefulClose(signal: ShutdownSignal) {
      console.info("Stopping server gracefully (test)")
      try {
        await closeServer(signal)
      }
      catch (error) {
        console.info("Graceful shutdown timed out.")
        throw error
      }
    }
    emitter.on("SIGINT", gracefulClose)
    emitter.on("SIGTERM", gracefulClose)
    return gracefulClose
  }
  return { addServerShutdown, app, close, closeHooks, emitter, exit, runtime }
}
