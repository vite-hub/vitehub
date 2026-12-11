import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { docsCatalog } from "@vite-hub/docs/navigation";
import { createDocsManifest } from "@vite-hub/docs/server";
import { features } from "@vite-hub/internal/features";
import { describe, expect, it } from "vitest";
import config from "../nuxt.config";
import {
  catalogHosts,
  catalogSectionSupport,
  filterCatalogGroups,
  isCatalogHost,
  sectionFeatureId,
} from "../app/utils/docs-catalog";

const docsRoot = resolve(import.meta.dirname, "..");
const manifest = await createDocsManifest({ dir: resolve(docsRoot, "content"), base: "/docs" });
const groups = docsCatalog(manifest, config.docs?.categories ?? []);

function sectionIdsOf(filtered: ReturnType<typeof filterCatalogGroups>): string[] {
  return filtered.flatMap(group => group.sections.map(entry => entry.section.id));
}

describe("docs catalog host filter", () => {
  it("lists the six catalog host tabs and marks Netlify and Deno experimental", () => {
    expect(catalogHosts.map(host => host.label)).toEqual([
      "All",
      "Cloudflare",
      "Vercel",
      "Node",
      "Netlify",
      "Deno",
    ]);
    expect(catalogHosts.filter(host => host.experimental).map(host => host.id)).toEqual([
      "netlify",
      "deno",
    ]);
    expect(isCatalogHost("cloudflare")).toBe(true);
    expect(isCatalogHost("unknown")).toBe(false);
  });

  it("maps docs section slugs to ViteHub feature ids", () => {
    expect(sectionFeatureId("agents")).toBe("agent");
    expect(sectionFeatureId("rate-limit")).toBe("rateLimit");
    expect(sectionFeatureId("workflows")).toBe("workflow");
    expect(sectionFeatureId("logs")).toBe("observability");
    expect(sectionFeatureId("cms")).toBe("content");
    expect(sectionFeatureId("kv")).toBe("kv");
    expect(sectionFeatureId("reference")).toBeUndefined();
  });

  it("excludes Start and keeps all non-Start sections when All is selected", () => {
    const filtered = filterCatalogGroups(groups, "all");
    expect(filtered.some(group => group.category === "Start")).toBe(false);
    const expectedIds = groups
      .filter(group => group.category !== "Start")
      .flatMap(group => group.sections.map(section => section.id));
    expect(sectionIdsOf(filtered)).toEqual(expectedIds);
    expect(catalogSectionSupport("browser", "all").experimental).toBe(true);
    expect(catalogSectionSupport("realtime", "all").experimental).toBe(true);
    expect(catalogSectionSupport("kv", "all").experimental).toBe(false);
    expect(catalogSectionSupport("kv", "all").provider).toBeNull();
  });

  it("reads real host providers and configuration requirements from the features registry", () => {
    const cfKv = catalogSectionSupport("kv", "cloudflare");
    expect(cfKv).toEqual({
      supported: true,
      experimental: false,
      needsConfig: false,
      provider: features.kv.hosts.cloudflare.level === "unsupported" ? null : features.kv.hosts.cloudflare.display,
    });

    const vercelDb = catalogSectionSupport("database", "vercel");
    expect(vercelDb.supported).toBe(true);
    expect(vercelDb.needsConfig).toBe(true);
    expect(vercelDb.provider).toBe("libSQL / D1 / Postgres");

    const vercelComments = catalogSectionSupport("comments", "vercel");
    expect(vercelComments.supported).toBe(true);
    expect(vercelComments.needsConfig).toBe(true);

    const nodeEmail = catalogSectionSupport("email", "node");
    expect(nodeEmail.supported).toBe(true);
    expect(nodeEmail.needsConfig).toBe(true);
    expect(nodeEmail.experimental).toBe(false);

    expect(catalogSectionSupport("browser", "cloudflare").experimental).toBe(true);
    expect(catalogSectionSupport("email", "vercel")).toMatchObject({ experimental: true, needsConfig: true });
  });

  it("filters out unsupported primitives on Netlify and Deno and flags supported ones experimental", () => {
    const netlifyIds = sectionIdsOf(filterCatalogGroups(groups, "netlify"));
    for (const unsupported of ["daemon", "rate-limit", "realtime"]) {
      expect(netlifyIds).not.toContain(unsupported);
    }
    expect(netlifyIds).toContain("kv");
    expect(netlifyIds).toContain("blob");
    expect(catalogSectionSupport("kv", "netlify")).toMatchObject({
      supported: true,
      experimental: true,
      needsConfig: true,
      provider: "Upstash / Redis",
    });

    const denoIds = sectionIdsOf(filterCatalogGroups(groups, "deno"));
    for (const unsupported of ["daemon", "queue", "rate-limit", "realtime", "sandbox"]) {
      expect(denoIds).not.toContain(unsupported);
    }
    expect(denoIds).toContain("kv");
    expect(denoIds).toContain("schedule");
    expect(catalogSectionSupport("kv", "deno")).toMatchObject({
      supported: true,
      experimental: true,
      needsConfig: false,
      provider: "Deno KV",
    });
    expect(catalogSectionSupport("blob", "deno")).toMatchObject({
      supported: true,
      experimental: true,
      needsConfig: true,
      provider: "S3",
    });
  });

  it.each(["netlify", "deno"] as const)("shows the documented Remote CDP setup on %s", (host) => {
    const browser = filterCatalogGroups(groups, host)
      .flatMap(group => group.sections)
      .find(entry => entry.section.id === "browser");
    expect(browser?.support).toEqual({
      supported: true,
      experimental: true,
      needsConfig: true,
      provider: "Remote CDP",
    });
  });

  it("only lists Webhooks on hosts that support queued delivery", () => {
    for (const host of catalogHosts) {
      const ids = sectionIdsOf(filterCatalogGroups(groups, host.id));
      expect(ids.includes("webhooks")).toBe(host.id !== "deno" && host.id !== "netlify");
    }
  });

  it("keeps general docs browsable without claiming host support", () => {
    const sections = filterCatalogGroups(groups, "deno").flatMap(group => group.sections);
    expect(sections.find(entry => entry.section.id === "reference")?.support.supported).toBeNull();
    expect(sections.find(entry => entry.section.id === "kv")?.support.supported).toBe(true);
  });

  it("drops categories that have no visible sections after filtering", () => {
    const onlyUnsupported = [{ category: "Only unsupported", sections: [{ id: "daemon" }, { id: "queue" }] }];
    expect(filterCatalogGroups(onlyUnsupported, "deno")).toEqual([]);
    expect(filterCatalogGroups(onlyUnsupported, "cloudflare")).toHaveLength(1);
  });

  it("keeps DocsCatalog compliant with ViteHub design defaults", () => {
    const source = readFileSync(resolve(docsRoot, "app/components/content/DocsCatalog.vue"), "utf8");
    expect(source).toContain("<UTabs");
    expect(source).toContain(':content="false"');
    expect(source).toContain("<UBadge");
    expect(source).toContain('<UBadge v-if="tile.support.experimental" label="Experimental"');
    expect(source).toContain('<UBadge v-if="tile.support.needsConfig" label="Needs config"');
    expect(source).not.toContain(":ui=");
    expect(source).not.toMatch(/<button\b/);
    expect(source).not.toMatch(/text-\[(?:[0-9]|1[01])px\]/);
  });
});
