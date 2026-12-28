import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { expect, it } from "vitest"

const execFileAsync = promisify(execFile)

it("imports general Capabilities without optional telemetry packages", async () => {
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
    import { registerHooks } from "node:module"
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (/^(evlog|posthog-node)(\\/|$)/.test(specifier)) {
        throw new Error("Optional telemetry must not load: " + specifier)
      }
      return nextResolve(specifier, context)
    } })
    const capabilities = await import("@vite-hub/agent/capabilities")
    if (typeof capabilities.access !== "function" || typeof capabilities.fetch !== "function") {
      throw new Error("Missing general Capabilities")
    }
    console.log("capabilities imported")
  `], { cwd: new URL("..", import.meta.url) })

  expect(stdout.trim()).toBe("capabilities imported")
})

it("imports Postgres State and creates a journal without loading SQLite drivers", async () => {
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
    import { registerHooks } from "node:module"
    const blocked = new Set(["@vite-hub/internal/runtime/sqlite-wasm", "drizzle-orm/sqlite-core", "@vite-hub/web-container/env"])
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (context.parentURL?.includes("/agent/dist/") && blocked.has(specifier)) {
        throw new Error("Unexpected SQLite import: " + specifier)
      }
      return nextResolve(specifier, context)
    } })
    await import("./dist/state/postgres.js")
    const { createDatabaseAgentInvocationStore } = await import("./dist/invocations/database.js")
    console.log(typeof createDatabaseAgentInvocationStore().claim)
  `], { cwd: new URL("..", import.meta.url) })
  expect(stdout.trim()).toBe("function")
})

it("imports the Agent sandbox lookup without loading the TCP relay", async () => {
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
    import { registerHooks } from "node:module"
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === "node:net") throw new Error("The sandbox relay loaded with the Agent")
      return nextResolve(specifier, context)
    } })
    const { activeProviderSandbox } = await import("@vite-hub/agent")
    console.log(typeof activeProviderSandbox)
  `], { cwd: new URL("..", import.meta.url) })
  expect(stdout.trim()).toBe("function")
})

it.each(["sessions", "usage"])("imports %s without loading the Agent runtime", async (entry) => {
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
    import { registerHooks } from "node:module"
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === "@vite-hub/runtime") throw new Error("Unexpected Agent runtime dependency")
      return nextResolve(specifier, context)
    } })
    const reader = await import("@vite-hub/agent/${entry}")
    console.log(typeof (reader.readAgentSession ?? reader.readAgentUsage))
  `], { cwd: new URL("..", import.meta.url) })
  expect(stdout.trim()).toBe("function")
})
