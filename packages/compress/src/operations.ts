/**
 * Contract: inspect operations for `@vite-hub/compress`. `compress.plan` is a read operation that
 * returns the `ResolvedCompressPlan` of the configured options for a host, or `null` when compression is off.
 * The host comes from the input, then from the host that `hubCompress` resolved, then from `detectHost()`, then `"node"`.
 */
import { detectHost } from "@vite-hub/internal/deployment"
import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { resolveCompressPlan } from "./plan.ts"

import type { AnyOperation } from "@vite-hub/internal/operations"
import type { CompressHost, ResolvedCompressPlan } from "./plan.ts"
import type { CompressOption } from "./types.ts"

const hosts = ["node", "cloudflare", "vercel", "netlify", "deno"] as const

const planInput = v.object({
  dev: v.optional(v.boolean()),
  host: v.optional(v.picklist(hosts)),
})

/** Builds the `compress.*` operations for the options that the app configured. */
export function createCompressOperations(options: CompressOption = true, defaultHost?: CompressHost): readonly AnyOperation[] {
  const plan = defineOperation<{ dev?: boolean, host?: CompressHost }, ResolvedCompressPlan | null>({
    cli: { namespace: "compress" },
    description: "Show the resolved compression and ETag plan for a host.",
    input: planInput,
    kind: "read",
    name: "compress.plan",
    run: input => resolveCompressPlan(options, input.host ?? defaultHost ?? detectHost() ?? "node", { dev: input.dev === true }) ?? null,
    user: false,
  })
  return [plan]
}

/** The `compress.*` operations with default options (`compress: true`). */
export const compressOperations: readonly AnyOperation[] = createCompressOperations()

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"
