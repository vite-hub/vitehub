import { join } from "node:path"

import * as vite from "vite"
import { expect, it, onTestFinished } from "vitest"

import { loadAllEnv, withViteStageServer } from "../src/vite-stage.ts"
import { tempDir, writeText } from "./support/temp.ts"

it.each([undefined, "config", false] as const)("loads Channel stage values from the resolved envDir (%s)", async (directory) => {
  const rootDir = await tempDir("vitehub-stage-env-")
  const previous = process.env.VITEHUB_TEST_STAGE_ORIGIN
  const envDir = directory === "config" ? join(rootDir, directory) : directory
  await writeText(join(rootDir, ".env.production"), "VITEHUB_TEST_STAGE_ORIGIN=https://root.example.com\n")
  if (typeof envDir === "string") {
    await writeText(join(envDir, ".env.production"), "VITEHUB_TEST_STAGE_ORIGIN=https://stage.example.com\n")
  }
  for (const override of [undefined, "https://override.example.com"]) {
    const origin = await withViteStageServer(vite, {
      env: { ...process.env, VITEHUB_TEST_STAGE_ORIGIN: override },
      envDir,
      rootDir,
      stage: "production",
    }, async () => process.env.VITEHUB_TEST_STAGE_ORIGIN)
    expect(origin).toBe(override ?? (directory === false ? undefined : `https://${directory === "config" ? "stage" : "root"}.example.com`))
    expect(process.env.VITEHUB_TEST_STAGE_ORIGIN).toBe(previous)
  }
})

it("drops the stderr writes of loadEnv and restores stderr after it, also when loadEnv throws", () => {
  const write = process.stderr.write
  onTestFinished(() => {
    process.stderr.write = write
  })
  const loadEnv = (mode: string, envDir: string | false, prefixes: string) => {
    process.stderr.write("vite:env using resolved env: { TOKEN: 'secret-canary' }\n")
    return { mode, envDir: String(envDir), prefixes }
  }
  const writes: unknown[] = []
  process.stderr.write = ((chunk: unknown) => writes.push(chunk) > 0) as typeof process.stderr.write
  expect(loadAllEnv(loadEnv, "production", "/app")).toEqual({ mode: "production", envDir: "/app", prefixes: "" })
  expect(() => loadAllEnv(() => { throw new Error("bad env file") }, "production", false)).toThrow("bad env file")
  process.stderr.write("after\n")
  expect(writes).toEqual(["after\n"])
})
