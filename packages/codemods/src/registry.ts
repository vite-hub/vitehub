import { docus } from "./docus/index.ts"
import { nuxtBetterAuth } from "./nuxt-better-auth/index.ts"
import { nuxtContent } from "./nuxt-content/index.ts"
import { nuxtCron } from "./nuxt-cron/index.ts"
import { nuxtSafeRuntimeConfig } from "./nuxt-safe-runtime-config/index.ts"
import { nuxtServerImports } from "./nuxt-server-imports/index.ts"
import { nuxthub } from "./nuxthub/index.ts"
import { ownerPlugins } from "./owner-plugins/index.ts"
import { primitives } from "./primitives/index.ts"
import { resend } from "./resend/index.ts"
import { t3Env } from "./t3-env/index.ts"
import { viteHubServer } from "./vite-hub-server/index.ts"

import type { Codemod } from "./types.ts"

/**
 * Every available codemod. Add a new codemod here to make the CLI list and run it. NuxtHub runs first: it renames
 * hub to vitehub in place and picks the host from the Wrangler config, and the others add to that vitehub key.
 * Keep `nuxt-server-imports` after the codemods that add helper calls. It scans for those calls again after edits.
 */
export const codemods: readonly Codemod[] = [
  nuxthub,
  nuxtSafeRuntimeConfig,
  t3Env,
  resend,
  nuxtCron,
  nuxtBetterAuth,
  docus,
  nuxtContent,
  ownerPlugins,
  primitives,
  nuxtServerImports,
  viteHubServer,
]
