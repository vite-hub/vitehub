import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import type { ViteHubHost } from "../src/deployment.ts"
import { resolveDeploymentPlan } from "../src/deployment.ts"
import type { FeatureId } from "../src/features.ts"
import { featureConfigKeys, featureHosts, featureIds, featurePackages, features, featureSupport, impliedFeatures, installSpecifier, isOwnerCheckedPackage } from "../src/features.ts"

interface OwnerManifest {
  peerDependencies: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

function manifest(name: string): OwnerManifest {
  return JSON.parse(readFileSync(new URL(`../../${name}/package.json`, import.meta.url), "utf8"))
}

const presets: ViteHubHost[] = ["aws-lambda", "cloudflare", "deno", "netlify", "node", "vercel"]

describe("feature catalog", () => {
  it("uses the S3 and Postgres clients for Supabase on Vercel", () => {
    expect(featurePackages("blob", { driver: "supabase" }, "vercel")).toEqual(featurePackages("blob", { driver: "s3" }, "vercel"))
    expect(featurePackages("database", { driver: "supabase" }, "vercel")).toContain("postgres")
  })

  it.each([
    ["queue", "postgres", "@vercel/queue"],
    ["workflow", "openworkflow", "@vercel/functions"],
  ] as const)("selects Vercel SDKs for %s unless another driver is explicit", (feature, driver, sdk) => {
    expect(featurePackages(feature, true, "vercel")).toContain(sdk)
    expect(featurePackages(feature, { driver: "vercel" }, "vercel")).toContain(sdk)
    expect(featurePackages(feature, { driver }, "vercel")).not.toContain(sdk)
  })

  it("selects the Async Workloads SDK for Queue on Netlify unless another driver is explicit", () => {
    expect(featurePackages("queue", true, "netlify")).toContain("@netlify/async-workloads")
    expect(featurePackages("queue", { driver: "netlify" }, "netlify")).toContain("@netlify/async-workloads")
    expect(featurePackages("queue", { driver: "postgres" }, "netlify")).not.toContain("@netlify/async-workloads")
    expect(featurePackages("queue", true, "vercel")).not.toContain("@netlify/async-workloads")
    expect(isOwnerCheckedPackage("queue", "@netlify/async-workloads")).toBe(true)
  })

  it("adds nodemailer only for the SMTP Email driver off Cloudflare, and leaves its check to Email", () => {
    expect(featurePackages("email", { driver: "smtp" }, "node")).toEqual(["@vite-hub/email", "nodemailer"])
    expect(featurePackages("email", { driver: "smtp" }, "cloudflare")).toEqual(["@vite-hub/email"])
    expect(featurePackages("email", { driver: "resend" }, "node")).toEqual(["@vite-hub/email"])
    expect(featurePackages("email", true, "cloudflare")).toEqual(["@vite-hub/email"])
    expect(isOwnerCheckedPackage("email", "nodemailer")).toBe(true)
    expect(isOwnerCheckedPackage("email", "@vite-hub/email")).toBe(false)
  })

  it("installs Drizzle in the peer range of every owner, which holds the release of the workspace catalog", () => {
    const catalog = readFileSync(new URL("../../../pnpm-workspace.yaml", import.meta.url), "utf8")
    for (const name of ["drizzle-orm", "drizzle-kit"]) {
      const version = catalog.match(new RegExp(`^\\s+${name}: (\\S+)$`, "mu"))?.[1]
      expect(version, name).toBeDefined()
      const specifier = installSpecifier(name)
      expect(specifier.startsWith(`${name}@`), specifier).toBe(true)
      const range = specifier.slice(name.length + 1)
      expect(range.split(" || "), name).toContain(version)
      for (const owner of ["vite-hub", "database", "auth"]) {
        const peer = manifest(owner).peerDependencies[name]
        if (peer) expect(peer, `${owner} ${name}`).toBe(range)
      }
    }
    expect(installSpecifier("@vite-hub/database")).toBe("@vite-hub/database")
    expect(installSpecifier("constructor")).toBe("constructor")
  })

  it("lists drizzle-orm for Auth, which requires it as a peer", () => {
    expect(features.auth.packages).toContain("drizzle-orm")
    const auth = manifest("auth")
    expect(auth.peerDependencies["drizzle-orm"]).toBeDefined()
    expect(auth.peerDependenciesMeta?.["drizzle-orm"]?.optional).not.toBe(true)
  })

  it("has one definition per feature id, keyed by its id", () => {
    expect(Object.keys(features).sort()).toEqual([...featureIds].sort())
    for (const id of featureIds) expect(features[id].id).toBe(id)
  })

  it("lists support for every host of every feature", () => {
    for (const id of featureIds) {
      expect(Object.keys(features[id].hosts).sort(), id).toEqual([...featureHosts].sort())
      for (const host of featureHosts) expect(featureSupport(id, host, "node").detail, `${id} on ${host}`).not.toBe("")
    }
  })

  it("matches every Deployment Plan service on every preset", () => {
    for (const preset of presets) {
      const plan = resolveDeploymentPlan(preset)
      for (const id of featureIds) {
        const { service } = features[id]
        if (!service) continue
        const policy = plan.services[service]
        const support = featureSupport(id, preset)
        if (!policy.supported) {
          expect(support.level, `${id} on ${preset}`).not.toBe("native")
          continue
        }
        expect(support, `${id} on ${preset}`).toMatchObject({ driver: policy.driver, guarantee: policy.guarantee, level: "native" })
      }
    }
  })

  it("covers every Deployment Plan service", () => {
    const services = Object.keys(resolveDeploymentPlan("cloudflare").services).sort()
    expect(featureIds.flatMap(id => features[id].service ?? []).sort()).toEqual(services)
  })

  it("names an option of the same feature or the editable starter's Database in explicit support", () => {
    for (const id of featureIds) {
      for (const host of featureHosts) {
        const support = featureSupport(id, host, "node")
        if (support.level === "explicit") {
          if (id === "content" || id === "cms") expect(support.option).toBe("database.connection")
          else expect(support.option.startsWith(`${id}.`), `${id} on ${host}`).toBe(true)
        }
      }
    }
  })

  it("does not turn Workflow on for Agent", () => {
    expect(impliedFeatures(["agent"])).toEqual([])
  })

  it("requires Database for Comments and Connections but not Console", () => {
    expect(impliedFeatures(["console"])).toEqual([])
    expect(impliedFeatures(["comments"])).toEqual(["database"])
    expect(impliedFeatures(["connections"])).toEqual(["database"])
    expect(impliedFeatures(["connections", "database"])).toEqual([])
    expect(impliedFeatures(["comments"], ["database"])).toEqual([])
  })

  it("only implies features that exist", () => {
    for (const id of featureIds) {
      for (const implication of features[id].implies) expect(featureIds as readonly FeatureId[]).toContain(implication.feature)
    }
  })

  it("lists features without a vitehub() key", () => {
    expect(featureIds.filter(id => !featureConfigKeys.includes(id))).toEqual(["choices", "cms", "content", "device", "flags", "forge", "forms", "gateways", "payments", "quotas", "search", "shell", "source", "sync", "webhooks"])
    expect(featureConfigKeys).toHaveLength(featureIds.length - 15)
    expect(features.flags.enabledByDiscovery).toEqual(["flags.ts", "flags.mts", "flags.js", "flags.mjs"])
    expect(features.search.enabledByDiscovery).toEqual(["search"])
    expect(features.content.enabledByDiscovery).toEqual(["content.ts", "content.mts", "content.js", "content.mjs", "content.cts", "content.cjs"])
    expect(features.forms.enabledByDiscovery).toEqual(["forms"])
    expect(features.source.enabledByDiscovery).toEqual(["sources"])
    expect(features.sync.enabledByDiscovery).toEqual(["sync"])
    expect(features.webhooks.enabledByDiscovery).toEqual(["webhooks"])
  })

  it("declares packages, implications, and starters for Forms, Webhooks, Sync, Device, Source, and CMS", () => {
    expect(featurePackages("forms", undefined, "node")).toEqual(["@vite-hub/forms", "valibot"])
    expect(impliedFeatures(["flags"])).toEqual(["database"])
    expect(features.flags.definition?.file("")).toBe("server/flags.ts")
    expect(impliedFeatures(["forms"])).toEqual(["database"])
    expect(impliedFeatures(["search"])).toEqual(["database"])
    expect(features.search.definition?.file("posts")).toBe("server/search/posts.ts")
    expect(features.forms.definition?.defaultName).toBe("contact")
    expect(features.forms.definition?.file("contact")).toBe("server/forms/contact.ts")

    expect(featurePackages("webhooks", undefined, "node")).toEqual(["@vite-hub/webhooks"])
    expect(impliedFeatures(["webhooks"])).toEqual(["database", "queue"])
    expect(features.webhooks.definition?.defaultName).toBe("notify")
    expect(features.webhooks.definition?.template("slack-alerts")).toContain("SLACK_ALERTS_WEBHOOK_URL")
    expect(features.webhooks.definition?.template("slack-alerts")).toContain("SLACK_ALERTS_WEBHOOK_SECRET")

    expect(featurePackages("sync", undefined, "node")).toEqual(["@vite-hub/sync"])
    expect(impliedFeatures(["sync"])).toEqual(["database"])
    expect(features.sync.definition?.defaultName).toBe("todos")
    expect(features.sync.definition?.template("project-items")).toContain('export const projectItems = sqliteTable("project_items"')

    expect(featurePackages("device", undefined, "node")).toEqual(["@vite-hub/device"])
    expect(impliedFeatures(["device"])).toEqual([])
    expect(features.device.definition).toBeUndefined()

    expect(featurePackages("source", undefined, "node")).toEqual([])
    expect(features.source.definition?.defaultName).toBe("docs")
    expect(features.source.definition?.template("handbook")).toContain('export default glob({ include: "handbook/**/*.md" })')

    expect(featurePackages("cms", undefined, "node")).toEqual(["@vite-hub/cms", "@vite-hub/content", "zod"])
    expect(features.cms.definition?.named).toBe(false)
    expect(features.cms.definition?.file("")).toBe("server/content.ts")
  })

  it("declares packages for Forge, Gateways, Choices, and Shell", () => {
    expect(featurePackages("forge", undefined, "node")).toEqual(["@vite-hub/forge"])
    expect(featurePackages("gateways", undefined, "node")).toEqual(["@vite-hub/gateways"])
    expect(featurePackages("choices", undefined, "node")).toEqual(["@vite-hub/choices", "@vite-hub/gateways"])
    expect(impliedFeatures(["choices"])).toEqual(["gateways"])
    expect(featurePackages("shell", undefined, "node")).toEqual(["@vite-hub/shell"])
  })

  it("installs the CMS packages and turns on Database, Workspace, and Blob for Content", () => {
    expect(featurePackages("content", undefined, "node")).toEqual(["@vite-hub/content", "@vite-hub/cms", "zod"])
    expect(impliedFeatures(["content"])).toEqual([])
  })

  it("turns on only Env by default", () => {
    expect(featureIds.filter(id => features[id].enabledByDefault)).toEqual(["env"])
  })

  it("requires the configured host for development lookups", () => {
    // @ts-expect-error Development needs a host, including when JavaScript calls this API.
    expect(() => featureSupport("workflow", "dev")).toThrow(/configured ViteHub host/)
  })

  it("uses process-local Rate Limit memory during Cloudflare development", () => {
    expect(featureSupport("rateLimit", "dev", "cloudflare")).toMatchObject({
      driver: "memory",
      guarantee: "process-local",
      level: "native",
    })
    expect(featureSupport("rateLimit", "cloudflare")).toMatchObject({
      driver: "durable-object",
      guarantee: "native",
      level: "native",
    })
  })

  it("registers Quotas as a Definition file that turns on the Database", () => {
    expect(features.quotas.configKey).toBe(false)
    expect(features.quotas.enabledByDiscovery).toEqual(["quotas.ts", "quotas.mts", "quotas.js", "quotas.mjs", "quotas.cts", "quotas.cjs"])
    expect(featurePackages("quotas", undefined, "node")).toEqual(["@vite-hub/quotas"])
    expect(impliedFeatures(["quotas"])).toEqual(["database"])
    expect(features.quotas.definition?.named).toBe(false)
    expect(features.quotas.definition?.file("")).toBe("server/quotas.ts")
  })

  it("registers Analytics as an opt-in feature that keeps events in the Database", () => {
    expect(features.analytics.enabledByDefault).toBe(false)
    expect(features.analytics.packages).toEqual(["@vite-hub/analytics"])
    expect(featureSupport("analytics", "cloudflare")).toMatchObject({ driver: "database", level: "native" })
  })

  it("registers Web Push as an opt-in feature that keeps subscriptions in the Database", () => {
    expect(features.webPush.enabledByDefault).toBe(false)
    expect(features.webPush.packages).toEqual(["@vite-hub/web-push"])
    expect(featureSupport("webPush", "cloudflare")).toMatchObject({ driver: "database", level: "native" })
  })

  it("registers Compress as an opt-in feature backed by @vite-hub/compress", () => {
    expect(features.compress.enabledByDefault).toBe(false)
    expect(features.compress.packages).toEqual(["@vite-hub/compress"])
    expect(features.compress.service).toBeUndefined()
    expect(featureSupport("compress", "node")).toMatchObject({ driver: "server", level: "native" })
    expect(featureSupport("compress", "cloudflare")).toMatchObject({ driver: "host", level: "native" })
    expect(featureSupport("compress", "dev", "cloudflare")).toMatchObject({ driver: "etag", level: "native" })
  })
})
