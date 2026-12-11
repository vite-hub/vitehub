import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { docsCatalog, docsRailGroups, docsSectionForPath, docsSidebarGroups, findDocsPage } from "@vite-hub/docs";
import { docsManifestPages, docsPanelPages, docsSectionPanels } from "@vite-hub/docs/navigation";
import { createDocsManifest } from "@vite-hub/docs/server";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import config from "../nuxt.config";
import { createDocsRedirectRouteRules, docsLegacyFragmentRedirects, docsPageRedirects, workerRawMarkdownRedirects } from "../modules/vitehub-docs/redirects";

const docsRoot = resolve(import.meta.dirname, "..");
const docsManifest = await createDocsManifest({ dir: resolve(docsRoot, "content"), base: "/docs" });
const categories = config.docs?.categories ?? [];
const railExclude = config.docs?.railExclude ?? [];

const serverPrimitiveSections = [
  "auth",
  "blob",
  "browser",
  "channels",
  "choices",
  "cms",
  "comments",
  "connections",
  "content",
  "daemon",
  "database",
  "device",
  "email",
  "env",
  "forge",
  "forms",
  "gateways",
  "i18n",
  "kv",
  "logs",
  "mcp",
  "queue",
  "rate-limit",
  "realtime",
  "sandbox",
  "schedule",
  "shell",
  "source",
  "sync",
  "webhooks",
  "workflow",
  "workspace",
];

function section(id: string) {
  const found = docsManifest.sections.find(candidate => candidate.id === id);
  if (!found) throw new Error(`Missing docs section ${id}`);
  return found;
}

describe("docs product navigation", () => {
  it("exposes UI, development, deployment, and reference without crowding the product rail", () => {
    const catalog = docsCatalog(docsManifest, categories);
    const rail = docsRailGroups(docsManifest, categories, railExclude);
    expect(railExclude).toEqual(["Develop and deploy", "Reference"]);
    expect(catalog.find(group => group.category === "Develop and deploy")?.sections.map(candidate => candidate.id))
      .toEqual(expect.arrayContaining(["console", "development", "frameworks", "hosts", "guides"]));
    expect(catalog.find(group => group.category === "Reference")?.sections.map(candidate => candidate.id))
      .toEqual(expect.arrayContaining(["reference", "compare"]));
    const railSectionIds = rail.flat().map(candidate => candidate.id);
    const excludedSectionIds = catalog
      .filter(group => railExclude.includes(group.category))
      .flatMap(group => group.sections.map(candidate => candidate.id));
    expect(excludedSectionIds).toEqual(expect.arrayContaining(["development", "frameworks", "hosts", "guides", "reference", "compare"]));
    for (const sectionId of excludedSectionIds) {
      expect(railSectionIds).not.toContain(sectionId);
    }
    expect(rail.map(group => group[0]?.category)).toEqual(categories.filter(category => !railExclude.includes(category)));
    expect(rail.find(group => group[0]?.category === "Agents")?.map(candidate => candidate.id)).toEqual(["agents", "presets", "gateways", "choices", "mcp"]);
    expect(rail.find(group => group[0]?.category === "App and UI")?.map(candidate => candidate.id)).toEqual(["ui", "docs-site", "comments", "forms", "i18n"]);
  });

  it("files every section under one catalog category", () => {
    expect(docsManifest.sections.filter(candidate => !candidate.category || !categories.includes(candidate.category)).map(candidate => candidate.id)).toEqual([]);

    const catalog = docsCatalog(docsManifest, categories);
    expect(catalog.map(group => group.category)).toEqual(categories);
    expect(catalog.find(group => group.category === "Start")?.sections.map(candidate => candidate.id)).toEqual([config.docs?.start?.section]);

    const byCategory = Object.fromEntries(catalog.map(group => [group.category, group.sections.map(candidate => candidate.id)]));
    expect(byCategory).toEqual({
      Start: ["getting-started"],
      Agents: ["agents", "presets", "gateways", "choices", "mcp"],
      Data: ["kv", "database", "blob", "sync", "device"],
      Compute: ["queue", "schedule", "workflow", "daemon", "sandbox", "shell", "browser"],
      Access: ["auth", "env", "connections", "forge", "rate-limit"],
      Messaging: ["email", "channels", "webhooks", "realtime"],
      "App and UI": ["ui", "docs-site", "comments", "forms", "i18n"],
      "Content and files": ["workspace", "source", "content", "cms", "markdown-template"],
      "Develop and deploy": ["frameworks", "hosts", "development", "cli", "console", "logs", "guides", "bundle", "codemods", "web-container"],
      Reference: ["reference", "compare"],
    });
  });

  it("orders every Server Primitive section by the product page template", () => {
    const template = ["Overview", "Get started", "Commands", "Files", "Ports", "Configure", "Server API", "Tasks", "Browser API", "Agent capability", "Hosts", "Limits and errors"];

    for (const sectionId of serverPrimitiveSections) {
      const product = section(sectionId);
      const pages = docsPanelPages(product, null).filter(page => page.navigation);
      const titles = pages.map(page => page.title);
      const templateTitles = titles.filter(title => template.includes(title));

      expect(pages[0]?.path, sectionId).toBe(`/docs/${sectionId}`);
      expect(titles[0], sectionId).toBe("Overview");
      expect(templateTitles, sectionId).toContain("Get started");
      expect(templateTitles.filter(title => title === "Server API" || title === "Tasks" || title === "Browser API"), sectionId).toHaveLength(1);
      expect(templateTitles, sectionId).toEqual(template.filter(title => templateTitles.includes(title)));
      expect(titles.slice(templateTitles.length).some(title => template.includes(title)), sectionId).toBe(false);

      const capability = pages.find(page => page.id === "agent-capability");
      if (capability) {
        expect(capability.title, sectionId).toBe("Agent capability");
        expect(capability.sourceTitle, sectionId).toBe(`${product.title} capability`);
      }
    }
  });

  it("resolves product Overviews by their section name and their sidebar label", () => {
    expect(findDocsPage(docsManifest, "/docs/kv")?.page).toMatchObject({ sourceTitle: "KV", title: "Overview" });
  });

  it("preserves the Agents Learning path title", () => {
    expect(findDocsPage(docsManifest, "/docs/agents/get-started")?.page.title).toBe("Learning path");
  });

  it("keeps Agent-only Capabilities inside the Agents section", () => {
    const capabilities = section("agents").pages.filter(page => page.id.startsWith("capabilities"));

    expect(capabilities.map(page => page.path)).toContain("/docs/agents/capabilities");
    expect(capabilities.map(page => page.path)).toContain("/docs/agents/capabilities/mcp");
    expect(capabilities.every(page => page.group === "Capabilities")).toBe(true);
  });

  it("uses the standard Agents sidebar groups", () => {
    const agentsSidebarGroups = [
      "Start",
      "Define",
      "Capabilities",
      "Channels and triggers",
      "Operate",
    ];
    expect(docsSidebarGroups(section("agents")).map(group => group.label)).toEqual(agentsSidebarGroups);
  });

  it("resolves the sidebar section from the route", () => {
    expect(docsSectionForPath(docsManifest, "/docs/kv/agent-capability/")?.id).toBe("kv");
    expect(docsSectionForPath(docsManifest, "/docs/agents/capabilities/mcp")?.id).toBe("agents");
    expect(docsSectionForPath(docsManifest, "/docs")).toBeNull();
    expect(docsSectionForPath(docsManifest, "/docs/unknown")).toBeNull();
  });

  it("puts reusable UI blocks after setup", () => {
    const groups = docsSidebarGroups(section("ui"));
    expect(groups.map(group => group.label)).toEqual([
      "Start",
      "AI components",
      "Blocks",
      "Parts",
      "Chat",
      "Collaboration",
      "Agent work",
      "Utilities",
    ]);
    expect(groups.find(group => group.label === "Blocks")?.pages.map(page => page.title))
      .toEqual(["Chat App", "Code Review", "Collaborative Editor"]);
  });

  it("enforces the standard sidebar group vocabulary across all sections", () => {
    const standardGroups = new Set(["Learn", "Build", "Deploy and operate"]);
    const sectionAllowlists: Record<string, ReadonlySet<string>> = {
      agents: new Set(["Start", "Define", "Capabilities", "Channels and triggers", "Operate"]),
      ui: new Set(["Start", "AI components", "Blocks", "Parts", "Chat", "Collaboration", "Agent work", "Utilities"]),
      console: new Set(["Start", "Use the Console", "Secure it", "Agents and tools", "Reference"]),
      guides: new Set(["Agents", "Chat bots", "Architecture"]),
    };

    const invalid: string[] = [];
    for (const candidate of docsManifest.sections) {
      const allowed = sectionAllowlists[candidate.id] ?? standardGroups;
      for (const page of docsPanelPages(candidate, null)) {
        if (page.group !== null && !allowed.has(page.group)) {
          invalid.push(`${candidate.id}:${page.path} (${page.group})`);
        }
      }
    }
    expect(invalid).toEqual([]);
  });

  it("groups every navigable page of a large section", () => {
    for (const sectionId of ["agents", "cli", "console", "development", "frameworks", "hosts", "reference", "ui"]) {
      const groups = docsSidebarGroups(section(sectionId));

      expect(groups.length, sectionId).toBeGreaterThan(0);
      expect(groups.every(group => group.label && group.pages.length > 0), sectionId).toBe(true);
    }

    expect(docsSidebarGroups(section("kv")).map(group => group.label)).toEqual([null]);
  });

  it("lists each topic once inside a section", () => {
    for (const candidate of docsManifest.sections) {
      if (candidate.id === "ui") continue;
      const pathsByTitle = new Map<string, string[]>();

      for (const page of docsPanelPages(candidate, null).filter(page => page.navigation && page.title !== "Overview")) {
        const title = page.title.toLowerCase();
        pathsByTitle.set(title, [...(pathsByTitle.get(title) || []), page.path]);
      }

      const duplicates = [...pathsByTitle].filter(([, paths]) => paths.length > 1);
      expect(duplicates, candidate.id).toEqual([]);
    }
  });

  it("keeps generated diagnostic codes in their own sidebar panels", () => {
    for (const sectionId of ["agents", "auth", "queue", "ui"]) {
      const product = section(sectionId);
      const panel = docsSectionPanels(product).find(candidate => candidate.page.id === "diagnostics");
      expect(panel?.count, sectionId).toBeGreaterThan(0);
      expect(docsPanelPages(product, panel!.page).length).toBe(panel!.count + 1);
      expect(docsSidebarGroups(product).flatMap(group => group.pages).some(page => page.id.startsWith("diagnostics"))).toBe(false);
    }
    expect(findDocsPage(docsManifest, "/docs/queue/diagnostics/queue_disabled")?.page.title).toBe("QUEUE_DISABLED");
  });

  it("renders the catalog and every product Overview as a landing page", () => {
    const landingSections = ["agents", "docs-site", ...serverPrimitiveSections];
    expect(docsManifest.root?.layout).toBe("landing");
    for (const candidate of docsManifest.sections) {
      const overview = candidate.pages.find(page => page.id === "index");
      expect(overview?.layout, candidate.id).toBe(landingSections.includes(candidate.id) ? "landing" : "article");
    }
    for (const sectionId of landingSections) {
      expect(readFileSync(resolve(docsRoot, `content/docs/${sectionId}/index.md`), "utf8"), sectionId).toMatch(/^---\n[\s\S]*?^layout: landing$[\s\S]*?^---$/m);
    }
    expect(findDocsPage(docsManifest, "/docs/kv/get-started")?.page.layout).not.toBe("landing");
  });

  it("keeps commas in frontmatter titles", () => {
    expect(findDocsPage(docsManifest, "/docs/agents/runtime-policy")?.page.title)
      .toBe("Runtime policy, approvals, and traces");
  });

  it("lists the trust pages outside the docs base", () => {
    expect(docsManifest.pages.map(page => page.path)).toEqual(expect.arrayContaining(["/", "/about", "/contact", "/privacy"]));
  });

  it("preserves the old Console bookmark for Site access without Auth", () => {
    expect(docsPageRedirects["/docs/development/console"]).toBe("/docs/console");
    expect(docsLegacyFragmentRedirects["/docs/console"]["site-access-without-auth"])
      .toBe("/docs/console/site-access#how-the-app-checks-a-visit");
  });

  it("redirects the old framework bookmark and renames the Hosts path", () => {
    expect(createDocsRedirectRouteRules()["/docs/frameworks-hosts"]?.redirect.to).toBe("/docs/hosts");
    expect(docsLegacyFragmentRedirects["/docs/hosts"]["choose-a-framework"])
      .toBe("/docs/frameworks#pick-your-framework");
    expect(createDocsRedirectRouteRules()["/docs/hosts"]).toBeUndefined();
  });

  it("redirects the old Nitro guide and its raw Markdown", () => {
    expect(createDocsRedirectRouteRules()["/docs/frameworks-hosts/nitro-unjs"]?.redirect.to)
      .toBe("/docs/frameworks/nitro");
    expect(workerRawMarkdownRedirects.get("/raw/docs/frameworks-hosts/nitro-unjs.md"))
      .toBe("/raw/docs/frameworks/nitro.md");
  });

  it("preserves old Choices diagnostic and CLI bookmarks", () => {
    const routeRules = createDocsRedirectRouteRules();
    expect(routeRules["/docs/decisions/diagnostics"]?.redirect.to).toBe("/docs/choices/diagnostics");
    expect(workerRawMarkdownRedirects.get("/raw/docs/decisions/diagnostics.md")).toBe("/raw/docs/choices/diagnostics.md");
    for (const path of ["/docs/cli", "/docs/cli/primitives"] as const) {
      expect(docsLegacyFragmentRedirects[path]["run-a-decision"]).toBe("/docs/cli/primitives#run-choices");
    }
  });

  it("redirects old installation bookmarks to sections in the framework guides", () => {
    const redirects = docsLegacyFragmentRedirects["/docs/getting-started/installation"];
    expect(redirects["add-vitehub-to-an-existing-nitro-app"]).toBe("/docs/frameworks/nitro#quick-start");
    expect(redirects["build-for-production"]).toBe("/docs/frameworks#pick-your-framework");
  });

  it("redirects each removed page and its raw Markdown copy to a published page, with one rule for both slash forms", () => {
    const routeRules = createDocsRedirectRouteRules();

    expect(docsPageRedirects["/docs/server-primitives/kv"]).toBe("/docs/kv");
    expect(docsPageRedirects["/docs/ui/built-for-vue"]).toBe("/docs/getting-started/built-for-vue");
    expect(docsPageRedirects["/docs/capabilities/db"]).toBe("/docs/database/agent-capability");
    expect(docsPageRedirects["/docs/capabilities/mcp"]).toBe("/docs/agents/capabilities/mcp");

    for (const [from, to] of Object.entries(docsPageRedirects)) {
      expect(findDocsPage(docsManifest, from), from).toBeNull();
      expect(findDocsPage(docsManifest, to), to).not.toBeNull();
      expect(routeRules[from]).toEqual({ redirect: { status: 301, to } });
      expect(routeRules[`${from}/`]).toBeUndefined();
      expect(routeRules[`/raw${from}.md`]).toBeUndefined();
      expect(workerRawMarkdownRedirects.get(`/raw${from}.md`)).toBe(`/raw${to}.md`);
      if (to === "/docs/workflow" || to.startsWith("/docs/workflow/")) {
        expect(routeRules[`${from}.md`]).toEqual({ redirect: { status: 301, to: `/raw${to}.md` } });
      }
    }
  });

  it("sends each old primitive landing, such as `/forms`, to its docs section in one hop", () => {
    const routeRules = createDocsRedirectRouteRules();
    const landings = Object.entries(routeRules)
      .filter(([from, rule]) => /^\/[a-z0-9-]+$/.test(from) && rule.redirect.to.startsWith("/docs/"));

    expect(routeRules["/forms"]).toEqual({ redirect: { status: 301, to: "/docs/forms" } });
    expect(routeRules["/databases"]?.redirect.to).toBe("/docs/database");
    expect(landings).toHaveLength(29);
    for (const [from, rule] of landings) {
      expect(findDocsPage(docsManifest, rule.redirect.to), from).not.toBeNull();
      expect(routeRules[rule.redirect.to], from).toBeUndefined();
      const markdownTarget = `/raw${rule.redirect.to}.md`;
      expect(routeRules[`${from}.md`], from).toEqual({ redirect: { status: 301, to: markdownTarget } });
      expect(routeRules[markdownTarget], from).toBeUndefined();
    }
  });

  it("enforces unique section order, valid category, canonical kind spelling, and ViteHub section icons", () => {
    const validKinds = new Set(["Tutorial", "Guide", "Reference", "Concept"]);
    const vitehubIcons = new Set(
      readdirSync(resolve(docsRoot, "../packages/icons/svg"))
        .filter(name => name.endsWith(".svg"))
        .map(name => `i-vitehub-${name.slice(0, -4)}`),
    );

    const navFiles: string[] = [];
    const walkNav = (dir: string, rel = "") => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walkNav(resolve(dir, entry.name), nextRel);
        else if (entry.name === ".navigation.yml") navFiles.push(nextRel);
      }
    };
    walkNav(resolve(docsRoot, "content/docs"));

    const nestedNavFiles = navFiles.filter(file => file.split("/").length !== 2);
    expect(nestedNavFiles).toEqual([]);

    const orders = new Map<number, string[]>();
    for (const file of navFiles) {
      const sectionId = file.split("/")[0]!;
      const raw = parse(readFileSync(resolve(docsRoot, "content/docs", file), "utf8")) as {
        order?: unknown;
        category?: unknown;
        icon?: unknown;
      };
      expect(typeof raw.order, sectionId).toBe("number");
      expect(Number.isFinite(raw.order), sectionId).toBe(true);
      const order = raw.order as number;
      orders.set(order, [...(orders.get(order) ?? []), sectionId]);

      expect(typeof raw.category, sectionId).toBe("string");
      expect(categories, sectionId).toContain(raw.category);

      expect(typeof raw.icon, sectionId).toBe("string");
      const icon = raw.icon as string;
      if (icon.startsWith("i-vitehub-")) {
        expect(vitehubIcons.has(icon), `${sectionId}: ${icon}`).toBe(true);
      } else {
        expect(vitehubIcons.has(`i-vitehub-${sectionId}`), `${sectionId} should use i-vitehub-${sectionId}`).toBe(false);
      }
    }

    const collisions = [...orders.entries()].filter(([, ids]) => ids.length > 1);
    expect(collisions).toEqual([]);

    const invalidKinds = docsManifestPages(docsManifest)
      .filter(page => page.kind !== null && !validKinds.has(page.kind))
      .map(page => `${page.path}: ${page.kind}`);
    expect(invalidKinds).toEqual([]);
  });
});
