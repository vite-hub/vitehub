import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createBlobVercelProvisionStep } from "../packages/blob/src/provision.ts"
import { runViteHubCli, runViteHubCliEntrypoint } from "../packages/cli/src/index.ts"

const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

describe("Vercel Blob provision status", () => {
  it.each([false, true])("checks existing store connections without applying with json=%s", async (json) => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-cli-blob-connection-status-"))
    directories.push(rootDir)
    let projectsMetadata: Array<{ projectId: string, environments: string[] }> = []
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(init?.method).toBe("GET")
      const body = new URL(String(input)).pathname === "/v1/storage/stores"
        ? { stores: [{ id: "store_1", name: "existing-blob", type: "blob" }] }
        : { store: { projectsMetadata } }
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
    })
    const step = createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" }))
    const loadConfig = async () => ({
      plugins: [{ vitehub: { cli: { namespaces: [], provision: [step] } } }],
      root: rootDir,
    })

    for (const connection of ["absent", "other-project", "equivalent", "complete-last", "complete-first"]) {
      const connected = ["equivalent", "complete-last", "complete-first"].includes(connection)
      const reusesStore = connection !== "other-project"
      projectsMetadata = connection === "absent" ? [] : [{
        projectId: connection === "other-project" ? "prj_other" : "prj_1",
        environments: ["production", "preview", "development"],
      }]
      if (connection === "complete-last") projectsMetadata.unshift({ projectId: "prj_1", environments: ["production"] })
      if (connection === "complete-first") projectsMetadata.push({ projectId: "prj_1", environments: ["production"] })
      const stdout = { write: vi.fn<(chunk: string | Uint8Array) => void>() }
      const exitCode = await runViteHubCli({
        args: ["provision", "status", "--host", "vercel", ...json ? ["--json"] : []],
        cwd: rootDir,
        env: { VERCEL_TOKEN: "secret-token", VERCEL_PROJECT_ID: "prj_1" },
        loadConfig,
        stdout,
      })

      expect(exitCode).toBe(0)
      const output = stdout.write.mock.calls.map(([chunk]) => String(chunk)).join("")
      if (json) {
        expect(JSON.parse(output)).toMatchObject({
          plan: {
            actions: [{ exists: reusesStore, kind: "vercel-blob-store", name: reusesStore ? "existing-blob" : "vitehub-blob", pending: !connected, step: "blob:vercel-blob" }],
            checked: true,
            pending: connected ? 0 : 1,
          },
          warnings: [],
        })
      }
      else {
        expect(output).toContain(`${reusesStore ? (connected ? "exists" : "pending") : "create"}\tvercel-blob-store\t${reusesStore ? "existing-blob" : "vitehub-blob"}\n`)
        expect(output).toContain(connected ? "plan: no pending actions\n" : "plan: 1 pending action.")
      }
      expect(output).not.toContain("secret-token")
    }
    expect(fetch).toHaveBeenCalledTimes(10)
    await expect(readFile(join(rootDir, ".vitehub/provision.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each([false, true])("fails status for an unrepairable project connection with json=%s", async (json) => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-cli-blob-blocked-status-"))
    directories.push(rootDir)
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(init?.method).toBe("GET")
      const body = new URL(String(input)).pathname === "/v1/storage/stores"
        ? { stores: [{ id: "store_1", name: "existing-blob", type: "blob" }] }
        : { store: { projectsMetadata: [{ projectId: "prj_1", environments: ["production"] }] } }
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
    })
    const stdout = { write: vi.fn<(chunk: string | Uint8Array) => void>() }
    const stderr = { write: vi.fn<(chunk: string | Uint8Array) => void>() }
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never)
    const step = createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" }))

    runViteHubCliEntrypoint({
      args: ["provision", "status", "--host", "vercel", ...json ? ["--json"] : []],
      cwd: rootDir,
      env: { VERCEL_TOKEN: "secret-token", VERCEL_PROJECT_ID: "prj_1" },
      loadConfig: async () => ({
        plugins: [{ vitehub: { cli: { namespaces: [], provision: [step] } } }],
        root: rootDir,
      }),
      stderr,
      stdout,
    })

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
    const diagnostic = stderr.write.mock.calls.map(([chunk]) => String(chunk)).join("")
    expect(diagnostic).toContain("BLOB_VERCEL_STORE_ENVIRONMENTS_MISSING")
    expect(diagnostic).toContain("without all required environments")
    expect(diagnostic).not.toContain("secret-token")
    expect(stdout.write).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(readFile(join(rootDir, ".vitehub/provision.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it.each([false, true])("reports a skipped project lookup as unchecked with json=%s", async (json) => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-cli-blob-status-"))
    directories.push(rootDir)
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected provider request"))
    const stdout = { write: vi.fn<(chunk: string | Uint8Array) => void>() }
    const stderr = { write: vi.fn<(chunk: string | Uint8Array) => void>() }
    const step = createBlobVercelProvisionStep(() => ({ access: "public", driver: "vercel" }))
    const args = ["provision", "status", "--host", "vercel", ...json ? ["--json"] : []]

    const exitCode = await runViteHubCli({
      args,
      cwd: rootDir,
      env: { VERCEL_TOKEN: "secret-token" },
      loadConfig: async () => ({
        plugins: [{ vitehub: { cli: { namespaces: [], provision: [step] } } }],
        root: rootDir,
      }),
      stderr,
      stdout,
    })

    expect(exitCode).toBe(0)
    const output = stdout.write.mock.calls.map(([chunk]) => String(chunk)).join("")
    const warning = "blob: skipping Vercel Blob, missing VERCEL_TOKEN/VERCEL_PROJECT_ID."
    if (json) {
      expect(JSON.parse(output)).toEqual({
        plan: { actions: [], checked: false, pending: 0 },
        provider: "vercel",
        recorded: {},
        schemaVersion: 1,
        stateFile: ".vitehub/provision.json",
        undeclared: [],
        warnings: [warning],
      })
      expect(stderr.write).not.toHaveBeenCalled()
    }
    else {
      expect(output).toBe("recorded vercel ids: none in .vitehub/provision.json\nplan: not checked\n")
      expect(stderr.write.mock.calls).toEqual([[`${warning}\n`]])
    }
    expect(output).not.toContain("secret-token")
    expect(fetch).not.toHaveBeenCalled()
    await expect(readFile(join(rootDir, ".vitehub/provision.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })
})
