import { EventEmitter } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"

import { consoleDevAccessNotice, consoleDevLink } from "../src/console/dev-access-notice.ts"
import { consoleVitePlugin } from "../src/console/vite.ts"

it("links only to usable local Consoles", () => {
  const local = "https://[::1]:5181/portal"
  expect(consoleDevLink("local", local)).toContain(`${local}/_vitehub/console/`)
  expect(consoleDevLink("token", local, {})).toContain(`${local}/_vitehub/console/`)
  expect(consoleDevLink("token", local, { VITEHUB_CONSOLE_KEY_CI: "invalid" })).toBeUndefined()
  expect(consoleDevLink("token", local, { VITEHUB_CONSOLE_KEY_CI: "a".repeat(43) })).toBeUndefined()
  expect(consoleDevLink("open", "http://192.168.0.38:3000/")).toBeUndefined()
  expect(consoleDevLink(undefined, local)).toBeUndefined()
})

describe("the startup warning of a development Console without signed calls", () => {
  it("says nothing when the server listens on loopback only, as a plain vite dev", () => {
    for (const address of ["127.0.0.1", "::1"]) {
      for (const mode of ["local", "open", "token"] as const) expect(consoleDevAccessNotice(mode, { address }, {}), `${mode} ${address}`).toBeUndefined()
    }
  })

  it("warns when the server listens on more than loopback", () => {
    for (const address of ["0.0.0.0", "::", "192.168.0.38", "100.88.128.32"]) {
      const notice = consoleDevAccessNotice("open", { address })
      expect(notice).toContain(address)
      expect(notice).toContain("Remove console.auth and set a VITEHUB_CONSOLE_KEY_<NAME>")
    }
    expect(consoleDevAccessNotice("local", { address: "0.0.0.0" })).toContain("Set console: true and a VITEHUB_CONSOLE_KEY_<NAME>")
  })

  it("says that sharing needs a key when console: true has none yet", () => {
    const notice = consoleDevAccessNotice("token", { address: "0.0.0.0" }, { VITEHUB_CONSOLE_KEY_CI: "" })
    expect(notice).toContain("without a signature")
    expect(notice).toContain("Set a VITEHUB_CONSOLE_KEY_<NAME>")
  })

  it("says nothing for signed calls or a server without a TCP address", () => {
    expect(consoleDevAccessNotice("token", { address: "0.0.0.0" }, { VITEHUB_CONSOLE_KEY_CI: "a".repeat(43) })).toBeUndefined()
    expect(consoleDevAccessNotice(undefined, { address: "0.0.0.0" })).toBeUndefined()
    expect(consoleDevAccessNotice("local", "/tmp/dev.sock")).toBeUndefined()
    expect(consoleDevAccessNotice("local", null)).toBeUndefined()
  })

  it.each([
    { address: "127.0.0.1", warns: false },
    { address: "0.0.0.0", warns: true },
  ])("warns about the open access of console: { auth: false } on $address only beyond loopback", async ({ address, warns }) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-console-access-notice-"))
    const http = Object.assign(new EventEmitter(), { address: () => ({ address, port: 3000, family: "IPv4" }) })
    try {
      const plugin = consoleVitePlugin({ console: { auth: false } })
      const config = plugin.config
      const configure = plugin.configureServer
      if (!config || !configure) throw new Error("Missing Console hooks")
      await Reflect.apply(typeof config === "function" ? config : config.handler, {}, [{ root }, { command: "serve", mode: "development" }])
      const logger = { info: vi.fn(), warn: vi.fn() }
      const host = warns ? "localhost" : "127.0.0.1"
      const printUrls = vi.fn()
      const server = {
        httpServer: http, config: { root, base: "/portal/", server: {}, logger }, watcher: new EventEmitter(),
        printUrls, resolvedUrls: { local: [`http://${host}:3000/portal/`] },
      }
      await Reflect.apply(typeof configure === "function" ? configure : configure.handler, {}, [server])
      http.emit("listening")
      server.printUrls()
      expect(printUrls).toHaveBeenCalledTimes(1)
      expect(logger.info).toHaveBeenCalledTimes(1)
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining(`http://${host}:3000/portal/_vitehub/console/`))
      if (warns) expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Remove console.auth"))
      else expect(logger.warn).not.toHaveBeenCalled()
    }
    finally {
      http.emit("close")
      await rm(root, { recursive: true, force: true })
    }
  })
})
