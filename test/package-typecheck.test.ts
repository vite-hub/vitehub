import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import ts from "typescript"
import { describe, expect, it } from "vitest"

import { packageTypecheckCompiler } from "./package-typecheck.mjs"

describe("package typecheck compiler", () => {
  it.each([
    ["darwin", "arm64"], ["darwin", "x64"],
    ["linux", "arm64"], ["linux", "x64"], ["win32", "arm64"], ["win32", "x64"],
  ])("uses tsrs on %s %s", (platform, arch) => {
    expect(packageTypecheckCompiler(platform, arch).href).toBe(
      new URL("./bin/tsrs", import.meta.resolve("tsrs/package.json")).href,
    )
  })

  it.each([
    ["linux", "arm"], ["freebsd", "x64"],
  ])("retains an available native compiler on %s %s", (platform, arch) => {
    const manifest = new URL(import.meta.resolve("typescript-native/package.json"))
    expect(packageTypecheckCompiler(platform, arch).href).toBe(new URL("./bin/tsc", manifest).href)
    const { optionalDependencies } = JSON.parse(readFileSync(manifest, "utf8"))
    expect(optionalDependencies).toHaveProperty(`@typescript/typescript-${platform}-${arch}`)
  })

  it.each([
    ["package launcher", new URL("./package-typecheck.mjs", import.meta.url)],
    ["fallback compiler", packageTypecheckCompiler("linux", "arm")],
  ])("%s checks the requested project without emitting and reports errors", (_, compiler) => {
    const root = mkdtempSync(join(tmpdir(), "vitehub-typecheck-"))
    try {
      writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ files: ["input.ts"] }))
      writeFileSync(join(root, "input.ts"), "export const value: string = 'valid'\n")
      const check = () => spawnSync(process.execPath, [fileURLToPath(compiler), "--noEmit", "-p", "tsconfig.json"], {
        cwd: root,
        encoding: "utf8",
      })
      const valid = check()
      expect(valid.error).toBeUndefined()
      expect(valid.status, valid.stdout + valid.stderr).toBe(0)
      expect(readdirSync(root).sort()).toEqual(["input.ts", "tsconfig.json"])

      writeFileSync(join(root, "input.ts"), "export const value: string = 42\n")
      const invalid = check()
      expect(invalid.error).toBeUndefined()
      expect(invalid.status).toBeGreaterThan(0)
      expect(invalid.stdout + invalid.stderr).toContain("TS2322")
      expect(readdirSync(root).sort()).toEqual(["input.ts", "tsconfig.json"])
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("checks every repeated project and fails when any of them has errors", () => {
    const root = mkdtempSync(join(tmpdir(), "vitehub-typecheck-"))
    try {
      for (const project of ["first", "second"]) {
        mkdirSync(join(root, project))
        writeFileSync(join(root, project, "tsconfig.json"), JSON.stringify({ files: ["input.ts"] }))
      }
      const check = () => spawnSync(process.execPath, [
        fileURLToPath(new URL("./package-typecheck.mjs", import.meta.url)),
        "--noEmit", "-p", "first/tsconfig.json", "-p", "second/tsconfig.json",
      ], { cwd: root, encoding: "utf8" })

      writeFileSync(join(root, "first", "input.ts"), "export const value: string = 42\n")
      writeFileSync(join(root, "second", "input.ts"), "export const value: number = 'text'\n")
      const invalid = check()
      expect(invalid.status).toBeGreaterThan(0)
      expect(invalid.stdout + invalid.stderr).toContain("first")
      expect(invalid.stdout + invalid.stderr).toContain("second")

      writeFileSync(join(root, "first", "input.ts"), "export const value: string = 'valid'\n")
      const second = check()
      expect(second.status).toBeGreaterThan(0)
      expect(second.stdout + second.stderr).toContain("second")

      writeFileSync(join(root, "second", "input.ts"), "export const value: number = 1\n")
      const valid = check()
      expect(valid.status, valid.stdout + valid.stderr).toBe(0)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("package type tests", () => {
  const packagesDir = fileURLToPath(new URL("../packages/", import.meta.url))
  const typeTests = readdirSync(packagesDir).flatMap((name) => {
    const testDir = join(packagesDir, name, "test")
    if (!existsSync(testDir)) return []
    return readdirSync(testDir).filter(file => file.endsWith(".test-d.ts")).map(file => [name, join(testDir, file)] as const)
  })

  it.each(typeTests)("%s typecheck covers %s", (name, file) => {
    const packageDir = join(packagesDir, name)
    const { scripts } = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as { scripts?: Record<string, string> }
    const projects = [...(scripts?.typecheck ?? "").matchAll(/-p\s+(\S+)/g)].map(match => join(packageDir, match[1]!))
    expect(projects, `${name} has no typecheck script`).not.toEqual([])
    const checked = projects.flatMap((configPath) => {
      const { config } = ts.readConfigFile(configPath, ts.sys.readFile)
      return ts.parseJsonConfigFileContent(config, ts.sys, packageDir, undefined, configPath).fileNames
    })
    expect(checked).toContain(file.replaceAll("\\", "/"))
  })
})

describe("package typecheck builds", () => {
  const packagesDir = fileURLToPath(new URL("../packages/", import.meta.url))
  const packages = readdirSync(packagesDir).flatMap((name) => {
    const packageDir = join(packagesDir, name)
    if (!existsSync(join(packageDir, "package.json"))) return []
    const { scripts } = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as { scripts?: Record<string, string> }
    return scripts?.typecheck && !/-t vite-hub#build/.test(scripts.typecheck) ? [[name, packageDir, scripts.typecheck] as const] : []
  })

  it.each(packages)("%s builds vite-hub first when the files it checks import it", (_, packageDir, script) => {
    const queue = [...script.matchAll(/-p\s+(\S+)/g)].flatMap((match) => {
      const configPath = join(packageDir, match[1]!)
      const { config } = ts.readConfigFile(configPath, ts.sys.readFile)
      return ts.parseJsonConfigFileContent(config, ts.sys, packageDir, undefined, configPath).fileNames
    })
    const seen = new Set<string>()
    const importers: string[] = []
    for (let file = queue.pop(); file; file = queue.pop()) {
      if (seen.has(file) || file.includes("/node_modules/") || !ts.sys.fileExists(file)) continue
      seen.add(file)
      for (const { fileName } of ts.preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles) {
        if (fileName === "vite-hub" || fileName.startsWith("vite-hub/")) importers.push(file)
        else if (fileName.startsWith(".")) queue.push(join(file, "..", fileName))
      }
    }
    expect(importers).toEqual([])
  }, 60_000)
})
