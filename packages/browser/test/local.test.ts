import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"
import { ok } from "./result.ts"
import { ViteHubError } from "@vite-hub/runtime"

import { createBrowser } from "../src/client.ts"
import { cdp } from "../src/controllers/cdp.ts"
import { attachCDPPage } from "../src/internal/cdp-page.ts"
import { findChromiumExecutable, localBrowser } from "../src/drivers/local.ts"

const busyRunnerStartupTimeout = "45s"
const markerExtension = join(import.meta.dirname, "fixtures", "marker-extension")

const tempDirectories: string[] = []

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map(path => rm(path, { force: true, recursive: true })))
})

describe("localBrowser", () => {
  it("turns asynchronous Chromium spawn failures into provider errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "chromium")
    await writeFile(executablePath, "not a program")
    const provider = localBrowser({ executablePath })

    await expect(provider.open()).rejects.toBeInstanceOf(ViteHubError)
    await expect(provider.open()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
  })

  it("rejects idleTimeout, which a local Chromium cannot honor", async () => {
    const provider = localBrowser({ executablePath: "/vitehub/does-not-exist/chromium" })

    await expect(provider.open({ idleTimeout: "2m" })).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
    await expect(provider.open({ idleTimeout: "2m" })).rejects.toThrow("configure an idle timeout for a local Chromium")
  })

  it("resolves the debugging endpoint from Chromium stderr even when split across chunks", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "chromium-stderr")
    const path = `/devtools/browser/${crypto.randomUUID()}`
    const line = `DevTools listening on ws://127.0.0.1:43211${path}\n`
    const splitAt = Math.floor(line.length / 2)
    await writeFile(executablePath, [
      "#!/usr/bin/env node",
      `process.stderr.write(${JSON.stringify(line.slice(0, splitAt))})`,
      `setTimeout(() => process.stderr.write(${JSON.stringify(line.slice(splitAt))}), 5)`,
      "setInterval(() => {}, 1000)",
      "",
    ].join("\n"))
    await chmod(executablePath, 0o755)
    const session = await localBrowser({ executablePath }).open()
    try {
      expect(session.connection.endpoint).toBe(`ws://127.0.0.1:43211${path}`)
    }
    finally {
      await session.close()
    }
  })

  it("passes unthrottled headless flags when starting Chromium", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "chromium-flags")
    const argsFile = join(root, "args.json")
    await writeFile(executablePath, `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)))\n`)
    await chmod(executablePath, 0o755)

    await expect(localBrowser({ executablePath, startupTimeout: "2s" }).open()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
    const args = JSON.parse(await readFile(argsFile, "utf8")) as string[]
    expect(args).toEqual(expect.arrayContaining([
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ]))
  })

  it("uses the debugging port Chromium binds for this profile", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "chromium")
    const path = `/devtools/browser/${crypto.randomUUID()}`
    await writeFile(executablePath, [
      "#!/usr/bin/env node",
      'import { writeFileSync } from "node:fs"',
      'import { join } from "node:path"',
      'if (!process.argv.includes("--remote-debugging-port=0")) process.exit(1)',
      'const profile = process.argv.find(arg => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length)',
      `writeFileSync(join(profile, "DevToolsActivePort"), "43210\\n${path}")`,
      "setInterval(() => {}, 1000)",
      "",
    ].join("\n"))
    await chmod(executablePath, 0o755)
    const session = await localBrowser({ executablePath }).open()
    try {
      expect(session.connection.endpoint).toBe(`ws://127.0.0.1:43210${path}`)
    }
    finally {
      await session.close()
    }
  })

  it("applies startupTimeout while the Chromium endpoint is unresponsive", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "unresponsive-browser")
    await writeFile(executablePath, "#!/usr/bin/env node\nsetInterval(() => {}, 1000)\n")
    await chmod(executablePath, 0o755)
    const provider = localBrowser({ executablePath, startupTimeout: "100ms" })

    const startedAt = Date.now()
    await expect(provider.open()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })

    expect(Date.now() - startedAt).toBeLessThan(2_000)
  })

  it("names the sandbox fix when Chromium finds no usable sandbox", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "sandboxed-browser")
    await writeFile(executablePath, [
      "#!/bin/sh",
      'case "$*" in *--no-sandbox*) sleep 5 ;; esac',
      'echo "FATAL:zygote_host_impl_linux.cc No usable sandbox!" >&2',
      "exit 1",
      "",
    ].join("\n"))
    await chmod(executablePath, 0o755)

    await expect(localBrowser({ executablePath }).open()).rejects.toMatchObject({
      cause: { code: "BROWSER_CHROMIUM_SANDBOX_UNAVAILABLE", fix: expect.stringContaining("BROWSER_SANDBOX=false") },
      code: "BROWSER_PROVIDER_ERROR",
    })
  })

  it("starts Chromium with only the extensions that the session asks for", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "chromium")
    await writeFile(executablePath, `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(join(root, "args.json"))}, JSON.stringify(process.argv.slice(2)))\n`)
    await chmod(executablePath, 0o755)
    const provider = localBrowser({ executablePath, startupTimeout: "2s" })
    const args = async () => JSON.parse(await readFile(join(root, "args.json"), "utf8")) as string[]

    await expect(provider.open()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
    expect(await args()).toEqual(expect.arrayContaining(["--disable-extensions", "--password-store=basic", "--use-mock-keychain"]))

    await expect(provider.open({ extensions: { paths: [markerExtension] } })).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
    expect(await args()).toEqual(expect.arrayContaining([
      `--disable-extensions-except=${markerExtension}`,
      `--load-extension=${markerExtension}`,
    ]))
    expect(await args()).not.toContain("--disable-extensions")
  })

  it("rejects an extension folder without a manifest and the Chromium headless shell", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const headlessShell = join(root, "chrome-headless-shell")
    await writeFile(headlessShell, "")

    await expect(localBrowser({ executablePath: headlessShell }).open({ extensions: { paths: [root] } })).rejects.toMatchObject({
      code: "BROWSER_EXTENSIONS_INVALID",
      message: expect.stringContaining("manifest.json"),
    })
    await expect(localBrowser({ executablePath: headlessShell }).open({ extensions: { paths: [markerExtension] } })).rejects.toMatchObject({
      code: "BROWSER_OPERATION_UNSUPPORTED",
      message: expect.stringContaining("headless shell"),
    })
  })

  it("rejects a comma in an extension folder path", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const folder = join(root, "first,second")
    await mkdir(folder)
    await writeFile(join(folder, "manifest.json"), "{}")

    await expect(Promise.resolve(localBrowser().open({ extensions: { paths: [folder] } }))).rejects.toMatchObject({
      code: "BROWSER_EXTENSIONS_INVALID",
      message: expect.stringContaining("comma"),
    })
  })

  it.skipIf(process.platform === "win32")("starts an explicit headless shell without optional extensions", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-browser-test-"))
    tempDirectories.push(root)
    const executablePath = join(root, "chrome-headless-shell")
    const argsFile = join(root, "args.json")
    await writeFile(executablePath, `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)))\n`)
    await chmod(executablePath, 0o755)

    await expect(localBrowser({ executablePath }).open({ extensions: { paths: [markerExtension], required: false } })).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
    const args = await readFile(argsFile, "utf8")
    expect(args).toContain('"--disable-extensions"')
    expect(args).not.toContain("--load-extension=")
  })

  it("rejects invalid startup timeouts before opening a browser", () => {
    expect(() => localBrowser({ executablePath: "/chromium", startupTimeout: "0ms" })).toThrow("startupTimeout must be greater than zero")
    expect(() => localBrowser({ executablePath: "/chromium", startupTimeout: "2147483648ms" })).toThrow("no greater than 2147483647ms")
    expect(() => localBrowser({ executablePath: "/chromium", startupTimeout: 15_000 as never })).toThrow(expect.objectContaining({
      code: "RUNTIME_DURATION_INVALID",
      fix: expect.stringContaining("\"15s\""),
    }))
  })
})

describe("findChromiumExecutable", () => {
  it.each([
    ["linux", "arm64", "chromium-1300", "chrome-linux-arm64/chrome"],
    ["linux", "arm64", "chromium_headless_shell-1300", "chrome-headless-shell-linux-arm64/chrome-headless-shell"],
    ["darwin", "arm64", "chromium-1300", "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"],
    ["darwin", "x64", "chromium-1300", "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"],
  ])("finds the Playwright executable on %s %s in %s", async (platform, arch, install, binary) => {
    const cache = await mkdtemp(join(tmpdir(), "vitehub-browser-cache-"))
    tempDirectories.push(cache)
    const executable = join(cache, install, binary)
    await mkdir(dirname(executable), { recursive: true })
    await writeFile(executable, "")
    await writeFile(join(cache, install, "INSTALLATION_COMPLETE"), "")
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!
    const archDescriptor = Object.getOwnPropertyDescriptor(process, "arch")!
    Object.defineProperty(process, "platform", { ...platformDescriptor, value: platform })
    Object.defineProperty(process, "arch", { ...archDescriptor, value: arch })
    try {
      expect(findChromiumExecutable({ PLAYWRIGHT_BROWSERS_PATH: cache })).toBe(executable)
    }
    finally {
      Object.defineProperty(process, "arch", archDescriptor)
      Object.defineProperty(process, "platform", platformDescriptor)
    }
  })
  it("prefers BROWSER_EXECUTABLE_PATH", () => {
    expect(findChromiumExecutable({ BROWSER_EXECUTABLE_PATH: " /opt/chromium/chrome " })).toBe("/opt/chromium/chrome")
  })

  it.runIf(process.platform === "linux")("finds the newest complete Chromium that Playwright installed", async () => {
    const cache = await mkdtemp(join(tmpdir(), "vitehub-playwright-cache-"))
    tempDirectories.push(cache)
    const install = async (name: string, binary: string, complete = true) => {
      await mkdir(join(cache, name, dirname(binary)), { recursive: true })
      await writeFile(join(cache, name, binary), "")
      if (complete) await writeFile(join(cache, name, "INSTALLATION_COMPLETE"), "")
    }
    await install("chromium-1200", "chrome-linux64/chrome")
    await install("chromium_headless_shell-1255", "chrome-headless-shell-linux64/chrome-headless-shell")
    await install("chromium-1300", "chrome-linux64/chrome", false)
    await install("chromium-815036", "chrome-linux/chrome")

    expect(findChromiumExecutable({ PLAYWRIGHT_BROWSERS_PATH: cache })).toBe(join(cache, "chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"))
    expect(findChromiumExecutable({ PLAYWRIGHT_BROWSERS_PATH: cache }, { extensions: true })).toBe(join(cache, "chromium-1200/chrome-linux64/chrome"))
    expect(findChromiumExecutable({ PLAYWRIGHT_BROWSERS_PATH: cache })).toBe(join(cache, "chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"))
    expect(findChromiumExecutable({ PLAYWRIGHT_BROWSERS_PATH: cache }, { extensions: true })).toBe(join(cache, "chromium-1200/chrome-linux64/chrome"))
  })

  it.runIf(process.platform === "linux")("memoizes repeated Playwright lookups for the same cache and options", async () => {
    const cache = await mkdtemp(join(tmpdir(), "vitehub-playwright-memo-"))
    tempDirectories.push(cache)
    const executable = join(cache, "chromium-1255", "chrome-linux64/chrome")
    await mkdir(dirname(executable), { recursive: true })
    await writeFile(executable, "")
    await writeFile(join(cache, "chromium-1255", "INSTALLATION_COMPLETE"), "")

    expect(findChromiumExecutable({ PLAYWRIGHT_BROWSERS_PATH: cache })).toBe(executable)
    await rm(join(cache, "chromium-1255", "INSTALLATION_COMPLETE"))
    expect(findChromiumExecutable({ PLAYWRIGHT_BROWSERS_PATH: cache })).toBe(executable)
  })

  it("names BROWSER_EXECUTABLE_PATH when the configured Chromium does not exist", async () => {
    const provider = localBrowser({ env: { BROWSER_EXECUTABLE_PATH: "/vitehub/does-not-exist/chromium" } })

    await expect(provider.open()).rejects.toMatchObject({
      code: "BROWSER_CHROMIUM_NOT_FOUND",
      fix: expect.stringContaining("BROWSER_EXECUTABLE_PATH"),
      message: expect.stringContaining("/vitehub/does-not-exist/chromium"),
    })
  })
})

describe.skipIf(!findChromiumExecutable())("localBrowser with the Chromium of this machine", () => {
  it("finds Chromium, opens a page, and reads its title and HTML", async () => {
    const session = await ok(createBrowser({ driver: localBrowser({ sandbox: false, startupTimeout: busyRunnerStartupTimeout }) }).open())
    try {
      const control = await ok(session.attach(cdp()))
      try {
        const { page } = await attachCDPPage(control.client)
        await page.goto("data:text/html,<!doctype html><title>Local title</title><p>hi</p>")
        expect(await page.title()).toBe("Local title")
        expect(await page.content()).toBe("<!DOCTYPE html><html><head><title>Local title</title></head><body><p>hi</p></body></html>")
      }
      finally {
        await control.release()
      }
    }
    finally {
      await session.close()
    }
  }, 60_000)
})
