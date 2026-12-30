import { mkdir } from "node:fs/promises"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { listWorkspacePackageInfos, listWorkspacePackageNames } from "../src/workspace-inventory.ts"
import { tempDir, writePackage } from "./support/temp.ts"

const repoRoot = resolve(import.meta.dirname, "../../..")

describe("workspace inventory", () => {
  it("lists publishable ViteHub packages from the workspace, and private ones on request", async () => {
    const root = await tempDir("vitehub-workspace-inventory-")
    await writePackage(join(root, "packages", "zeta"), { name: "@vite-hub/zeta" })
    await writePackage(join(root, "packages", "framework"), { name: "vite-hub" })
    await writePackage(join(root, "packages", "internal"), { name: "@vite-hub/internal", private: true })
    await writePackage(join(root, "packages", "other"), { name: "other-package" })
    await mkdir(join(root, "packages", "no-manifest"), { recursive: true })

    expect(listWorkspacePackageNames(root)).toEqual(["framework", "zeta"])
    expect(listWorkspacePackageNames(root, { includePrivate: true })).toEqual(["framework", "internal", "zeta"])
  })

  it("maps the framework workspace to the unscoped npm package", () => {
    expect(listWorkspacePackageInfos(repoRoot).find(entry => entry.name === "vite-hub")).toEqual(
      expect.objectContaining({
        name: "vite-hub",
        packageName: "vite-hub",
        private: false,
      }),
    )
  })

  it("maps the cli workspace to the scoped npm package", () => {
    expect(listWorkspacePackageInfos(repoRoot).find(entry => entry.name === "cli")).toEqual(
      expect.objectContaining({
        name: "cli",
        packageName: "@vite-hub/cli",
        private: false,
      }),
    )
  })

  it("can include private workspace packages when requested", () => {
    expect(listWorkspacePackageInfos(repoRoot).find(entry => entry.name === "internal")).toEqual(
      expect.objectContaining({
        name: "internal",
        packageName: "@vite-hub/internal",
        private: true,
      }),
    )
  })
})
