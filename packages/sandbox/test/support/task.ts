import { symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { onTestFinished, vi } from "vitest"

import type { SandboxTaskConfig, SandboxTaskDefinitionOptions } from "../../src/task/module-types.ts"
import {
  resetSandboxTaskRuntimeState,
  setSandboxTaskRuntimeConfig,
  setSandboxTaskRuntimeRegistry,
  type SandboxTaskRegistryEntry,
  type SandboxTaskRuntimeRegistry,
} from "../../src/task/runtime/state.ts"
import { type FileTreeValue, writeFiles } from "./fs.ts"
import { tempRoot } from "./temp-root.ts"

export const VERCEL_CREDENTIAL_ENV_NAMES = [
  "VERCEL",
  "VERCEL_URL",
  "VERCEL_OIDC_TOKEN",
  "VERCEL_OIDC_TOKEN_FILE",
  "VERCEL_TOKEN",
  "VERCEL_TEAM_ID",
  "VERCEL_PROJECT_ID",
  "VITE_SANDBOX_TOKEN",
  "VITE_SANDBOX_TEAM_ID",
  "VITE_SANDBOX_PROJECT_ID",
] as const

export function clearVercelEnv(value?: string) {
  for (const name of VERCEL_CREDENTIAL_ENV_NAMES) vi.stubEnv(name, value)
}

export function taskBundle(
  source: string,
  options?: SandboxTaskDefinitionOptions,
): SandboxTaskRegistryEntry {
  return {
    bundle: { entry: "index.mjs", modules: { "index.mjs": source } },
    ...(options === undefined ? {} : { options }),
  }
}

export function projectTaskBundle(
  source: string,
  config: {
    digest?: string
    files?: Record<string, string>
    install?: { args: string[]; command: "npm" | "pnpm" | "yarn"; cwd: string }
    options?: SandboxTaskDefinitionOptions
  } = {},
): SandboxTaskRegistryEntry {
  const files = Object.fromEntries(
    Object.entries(config.files ?? { "package.json": "{\"type\":\"module\"}" }).map(([path, contents]) => [
      path,
      { contents: Buffer.from(contents).toString("base64"), encoding: "base64" as const },
    ]),
  )
  return {
    bundle: {
      entry: "index.mjs",
      modules: { "index.mjs": source },
      project: {
        digest: config.digest ?? "a".repeat(64),
        files,
        install: config.install ?? { args: ["install"], command: "npm", cwd: "." },
        packagePath: ".",
      },
    },
    ...(config.options === undefined ? {} : { options: config.options }),
  }
}

export function registerSandboxTask(
  config: SandboxTaskConfig,
  registry: SandboxTaskRuntimeRegistry,
) {
  setSandboxTaskRuntimeConfig(config)
  setSandboxTaskRuntimeRegistry(registry)
  onTestFinished(() => resetSandboxTaskRuntimeState())
}

export async function createTaskApp(
  prefix: string,
  files: Readonly<Record<string, FileTreeValue>>,
  options: { name?: string; parent?: string; symlinkType?: "dir" | "junction" } = {},
) {
  const rootDir = await tempRoot(prefix, options.parent ?? tmpdir())
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({ name: options.name ?? "sandbox-task-fixture", private: true, type: "module" }),
  )
  await symlink(
    resolve(import.meta.dirname, "../../../../node_modules"),
    join(rootDir, "node_modules"),
    options.symlinkType ?? "dir",
  )
  await writeFiles(rootDir, files)
  return rootDir
}
