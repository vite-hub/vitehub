import { resolve } from "node:path"

import { defineConfig } from "vite"

const VITEHUB_MODES = {
  e2e: "e2e",
  blob: "blob",
  chat: "chat",
  db: "db",
  env: "env",
  kv: "kv",
  queue: "queue",
  schedule: "schedule",
  sandbox: "sandbox",
  workspace: "workspace",
  workflow: "workflow",
} as const

type ViteHubMode = typeof VITEHUB_MODES[keyof typeof VITEHUB_MODES]

function isViteHubMode(mode: string | undefined): mode is ViteHubMode {
  return mode !== undefined && Object.values<string>(VITEHUB_MODES).includes(mode)
}

const inputByMode: Record<ViteHubMode, string> = {
  e2e: "src/server.e2e.ts",
  blob: "src/server.blob.ts",
  chat: "src/server-chat.ts",
  db: "src/server.db.ts",
  env: "src/server-env.ts",
  kv: "src/server.ts",
  queue: "src/server.ts",
  schedule: "src/daily-marker.schedule.ts",
  sandbox: "src/server.ts",
  workspace: "src/server-workspace.ts",
  workflow: "src/server-workflow.ts",
}

function resolveBuildMode(viteMode: string): ViteHubMode {
  const mode = process.env.VITEHUB_VITE_MODE
  if (isViteHubMode(mode)) return mode
  return isViteHubMode(viteMode) ? viteMode : VITEHUB_MODES.queue
}

export default defineConfig(async ({ mode }) => {
  const buildMode = resolveBuildMode(mode)
  const input = inputByMode[buildMode]
  const hosting = process.env.VITEHUB_HOST || ""
  const baseConfig = {
    appType: "custom" as const,
    build: {
      outDir: "dist/client",
      rolldownOptions: {
        external: ["@agntn/web"],
        input: resolve(import.meta.dirname, input),
      },
    },
  }

  if (buildMode === VITEHUB_MODES.e2e) {
    const [{ hubBlob }, { hubDatabase }, { hubKV }, { hubQueue }, { hubSchedule }, { hubSandboxTask }, { hubWorkspace }, { hubWorkflow }] = await Promise.all([
      import("@vite-hub/blob/vite"),
      import("@vite-hub/database/vite"),
      import("@vite-hub/kv/vite"),
      import("@vite-hub/queue/vite"),
      import("@vite-hub/schedule/vite"),
      import("@vite-hub/sandbox/task/vite"),
      import("@vite-hub/workspace/vite"),
      import("@vite-hub/workflow/vite"),
    ])
    const { createViteE2EComposer, resolveViteE2EModuleOptions, resolveViteE2EOptions, withoutProviderOutput } = await import("./build/vite-e2e")
    const composerOptions = resolveViteE2EOptions(import.meta.dirname, hosting)
    const moduleOptions = resolveViteE2EModuleOptions(hosting)

    return {
      ...baseConfig,
      build: {
        ...baseConfig.build,
        rolldownOptions: {
          ...baseConfig.build.rolldownOptions,
          external: [
            "@agntn/web",
            "@cloudflare/sandbox",
            "cloudflare:workers",
            "workflow",
            "workflow/api",
            "workflow/runtime",
          ],
        },
        ssr: true,
      },
      plugins: [
        withoutProviderOutput(hubQueue(moduleOptions.queue)),
        withoutProviderOutput(hubSchedule()),
        withoutProviderOutput(hubKV(moduleOptions.kv ?? {})),
        withoutProviderOutput(hubWorkflow(moduleOptions.workflow)),
        hubBlob(composerOptions.hosting.includes("vercel") ? { access: "private", driver: "vercel" } : {}),
        withoutProviderOutput(hubDatabase()),
        hubSandboxTask(composerOptions.sandbox),
        withoutProviderOutput(hubWorkspace({ store: { driver: "memory" } })),
        createViteE2EComposer({
          ...composerOptions,
          clientOutDir: "dist/client",
          rootDir: import.meta.dirname,
          workspace: composerOptions.workspace,
        }),
      ],
    }
  }

  if (buildMode === VITEHUB_MODES.workflow) {
    const { hubWorkflow } = await import("@vite-hub/workflow/vite")
    return {
      ...baseConfig,
      plugins: [hubWorkflow({}, { includeUserAppEntry: "server-workflow.ts" })],
    }
  }

  const { vitehub } = await import("vite-hub")
  const { env } = await import("vite-hub/env")
  const { detectHost } = await import("@vite-hub/internal/deployment")
  const host = detectHost()
  const features = {
    blob: { blob: {} },
    chat: {
      agent: host === "netlify" || host === "deno" ? { invocations: false } : true,
      ...(host === "netlify" ? { queue: false, workflow: false } : {}),
    },
    db: { database: true },
    env: {
      env: {
        define: { __VITEHUB_PLAYGROUND_ENV__: env({ default: "enabled" }) },
        public: { appName: env({ default: "Vite playground" }) },
      },
    },
    kv: { kv: {}, queue: {} },
    queue: { kv: {}, queue: {} },
    sandbox: { sandbox: { tasks: {} } },
    schedule: { kv: {}, schedule: true },
    workspace: { workspace: {} },
  } as const

  const options = Object.hasOwn(features, buildMode) ? features[buildMode] : undefined
  if (!options) throw new Error(`Unknown ViteHub playground mode: ${buildMode}`)

  return {
    appType: "custom" as const,
    build: { outDir: "dist/client" },
    nitro: { serverEntry: `./${input}` },
    plugins: [vitehub(options)],
  }
})
