import { expectTypeOf, it } from "vitest"

import type { FeatureConfigKey } from "@vite-hub/internal/features"
import type { SandboxTaskOptions } from "vite-hub"

import type { ViteHubOptions } from "../src/index.ts"

it("exports the Sandbox Task owner options", () => {
  expectTypeOf<SandboxTaskOptions>().toEqualTypeOf<import("@vite-hub/sandbox/task/vite").SandboxTaskOptions>()
})

it("lists every feature key of ViteHubOptions", () => {
  expectTypeOf<FeatureConfigKey>().toEqualTypeOf<Exclude<keyof ViteHubOptions, "bundle" | "cloudflare" | "dataDir" | "deploy" | "device" | "docker" | "errorReport" | "health" | "logs" | "name" | "node" | "host" | "poweredBy" | "publicUrl" | "redirects" | "sameOriginWrites" | "security" | "seo" | "systemd" | "trustProxy" | "ui" | "webContainer" | "webhooks">>()
})
