import { describe, expect, it } from "vitest"

import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { FeatureId } from "@vite-hub/internal/features"
import { featureConfigKeys, features, featureSupport } from "@vite-hub/internal/features"

import { resolveCacheStorage } from "../src/cache-storage.ts"
import { optionalFeaturePackages } from "../src/internal/optional-owners.ts"

const presets: ViteHubHost[] = ["aws-lambda", "cloudflare", "deno", "netlify", "node", "vercel"]

describe("feature catalog parity with vite-hub", () => {
  it("names the same packages as optionalFeaturePackages", () => {
    for (const id of featureConfigKeys) {
      const expected = id === "observability"
        ? ["evlog"]
        : (optionalFeaturePackages as Partial<Record<FeatureId, readonly string[]>>)[id] ?? []
      expect(features[id].packages, id).toEqual(expected)
    }
  })

  it("adds the CMS and Zod to the Content owner package, which has no vitehub() key", () => {
    expect(features.content.packages).toEqual([...optionalFeaturePackages.content, "@vite-hub/cms", "zod"])
  })

  it("agrees with resolveCacheStorage about the default store of every preset", () => {
    for (const preset of presets) {
      const native = featureSupport("cache", preset).level === "native"
      if (native) expect(() => resolveCacheStorage(true, preset), preset).not.toThrow()
      else expect(() => resolveCacheStorage(true, preset), preset).toThrow()
    }
  })
})
