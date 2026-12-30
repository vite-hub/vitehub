import type { Codemod } from "./types.ts"

type CodemodMeta = Pick<Codemod, "name" | "description" | "usage" | "detectAfterEdits">

const loadTarget = Symbol("loadCodemod")

interface LazyCodemod extends Codemod {
  [loadTarget]: () => Promise<Codemod>
}

function lazyCodemod(meta: CodemodMeta, load: () => Promise<Codemod>): LazyCodemod {
  let loaded: Promise<Codemod> | undefined
  const get = () => (loaded ??= load())
  return {
    ...meta,
    [loadTarget]: get,
    detect: async context => await (await get()).detect(context),
    run: async context => await (await get()).run(context),
  }
}

function isLazyCodemod(codemod: Codemod): codemod is LazyCodemod {
  return loadTarget in codemod
}

/** Returns the underlying codemod instance when `codemod` is a lazy registry wrapper. */
export async function resolveCodemod(codemod: Codemod): Promise<Codemod> {
  return isLazyCodemod(codemod) ? await codemod[loadTarget]() : codemod
}

/**
 * Every available codemod. Add a new codemod here to make the CLI list and run it. NuxtHub runs first: it renames
 * hub to vitehub in place and picks the host from the Wrangler config, and the others add to that vitehub key.
 * Keep `nuxt-server-imports` after the codemods that add helper calls. It scans for those calls again after edits.
 */
export const codemods: readonly Codemod[] = [
  lazyCodemod({
    name: "nuxthub",
    description: "Move a Nuxt app from NuxtHub 0.10 (@nuxthub/core) to ViteHub KV, Blob, Database, and cache through vite-hub/nuxt.",
    usage: "[dir]",
  }, () => import("./nuxthub/index.ts").then(module => module.nuxthub)),
  lazyCodemod({
    name: "nuxt-safe-runtime-config",
    description: "Move a Nuxt or Nitro 3 app from nuxt-safe-runtime-config to ViteHub Env.",
    usage: "[dir]",
  }, () => import("./nuxt-safe-runtime-config/index.ts").then(module => module.nuxtSafeRuntimeConfig)),
  lazyCodemod({
    name: "t3-env",
    description: "Move a Nuxt app from @t3-oss/env-nuxt createEnv() to ViteHub Env through vite-hub/nuxt.",
    usage: "[dir]",
  }, () => import("./t3-env/index.ts").then(module => module.t3Env)),
  lazyCodemod({
    name: "resend",
    description: "Move nuxt-resend and Resend SDK emails.send() calls to ViteHub Email through vite-hub/nuxt.",
    usage: "[dir]",
  }, () => import("./resend/index.ts").then(module => module.resend)),
  lazyCodemod({
    name: "nuxt-cron",
    description: "Move nuxt-cron jobs to ViteHub Schedule Definitions through vite-hub/nuxt.",
    usage: "[dir]",
  }, () => import("./nuxt-cron/index.ts").then(module => module.nuxtCron)),
  lazyCodemod({
    name: "nuxt-better-auth",
    description: "Move a Nuxt app from @nuxtjs/better-auth to ViteHub Auth through vite-hub/nuxt.",
    usage: "[dir]",
  }, () => import("./nuxt-better-auth/index.ts").then(module => module.nuxtBetterAuth)),
  lazyCodemod({
    name: "docus",
    description: "Move a Docus site to @vite-hub/docs: the module, the site options, and the page frontmatter.",
    usage: "[dir]",
  }, () => import("./docus/index.ts").then(module => module.docus)),
  lazyCodemod({
    name: "nuxt-content",
    description: "Move Nuxt Content collections from content.config.ts to ViteHub Content Sources through vite-hub/nuxt.",
    usage: "[dir]",
  }, () => import("./nuxt-content/index.ts").then(module => module.nuxtContent)),
  lazyCodemod({
    name: "owner-plugins",
    description: "Move owner Vite plugins, such as hubKV() from @vite-hub/kv/vite, into vitehub({ kv })",
    usage: "[dir]",
  }, () => import("./owner-plugins/index.ts").then(module => module.ownerPlugins)),
  lazyCodemod({
    name: "primitives",
    description: "Apply the rename tables of the ViteHub primitives: renamed options, renamed methods and number durations",
    usage: "[dir]",
  }, () => import("./primitives/index.ts").then(module => module.primitives)),
  lazyCodemod({
    name: "nuxt-server-imports",
    description: "Import the ViteHub server helpers, such as kv and useQueue, from vite-hub/* in Nuxt server files that used the auto-imports",
    usage: "[dir]",
    detectAfterEdits: true,
  }, () => import("./nuxt-server-imports/index.ts").then(module => module.nuxtServerImports)),
  lazyCodemod({
    name: "vite-hub-server",
    description: "Import the H3 server API from vite-hub/server instead of h3 or nitro/h3",
    usage: "[dir]",
  }, () => import("./vite-hub-server/index.ts").then(module => module.viteHubServer)),
]
