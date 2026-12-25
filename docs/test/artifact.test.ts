import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestHarness } from "wrangler";

import { cmsAvailability } from "../app/components/landing/cms-availability";
import { supportMatrixGroups } from "../app/data/support-matrix";
import { usedIconCollection } from "../modules/vitehub-docs/used-icons";

import type { Unstable_RawConfig } from "wrangler";

const docsRoot = resolve(import.meta.dirname, "..");
const serverRoot = resolve(docsRoot, ".output/server");
const workerConfig: Unstable_RawConfig = JSON.parse(readFileSync(resolve(serverRoot, "wrangler.json"), "utf8"));
const server = createTestHarness({
  root: serverRoot,
  workers: [{ config: { ...workerConfig, no_bundle: false, rules: [] } }],
});

beforeAll(async () => {
  await server.listen();
});
afterAll(() => server.close());

describe("Cloudflare docs artifact", () => {
  it.each([
    { path: "/docs/comments", rows: ["comments"] },
    {
      path: "/docs/hosts/support-matrix",
      rows: supportMatrixGroups.flatMap(group => group.rows.map(row => row.id)),
    },
  ])("renders the expected support matrix rows on $path", async ({ path, rows }) => {
    const response = await server.fetch(path, { headers: { accept: "text/html" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(Array.from(html.matchAll(/<tr\b[^>]*\bdata-row="([^"]+)"/g), match => match[1])).toEqual(rows);
  });

  it.each(["simple-icons", "vscode-icons"])("serves each %s icon the sources name without bundling the rest of the set", async (prefix) => {
    const used = Object.keys(usedIconCollection(prefix).icons);
    const full: { icons: Record<string, object> } = JSON.parse(readFileSync(createRequire(import.meta.url).resolve(`@iconify-json/${prefix}/icons.json`), "utf8"));
    const unused = Object.keys(full.icons).find(name => !used.includes(name))!;
    const response = await server.fetch(`/api/_nuxt_icon/${prefix}.json?icons=${[...used, unused].join(",")}`);
    expect(response.status).toBe(200);
    const served: { icons: Record<string, object> } = await response.json();
    expect(Object.keys(served.icons).sort()).toEqual(used.sort());
  });

  it("excludes Worker sourcemaps from the deployment", () => {
    const serverDir = resolve(docsRoot, ".output/server");
    const config: unknown = JSON.parse(readFileSync(resolve(serverDir, "wrangler.json"), "utf8"));
    expect(config).toMatchObject({ upload_source_maps: false });
    expect(readdirSync(serverDir, { recursive: true }).filter(file => !file.startsWith(`.wrangler${sep}`) && file.endsWith(".map"))).toEqual([]);
  });

  it.each([
    ["/docs/frameworks-hosts/nuxt", "/docs/frameworks/nuxt"],
    ["/docs/frameworks-hosts/nuxt-server-auto-imports", "/docs/frameworks/nuxt-server-auto-imports"],
    ["/raw/docs/frameworks-hosts/nuxt.md", "/raw/docs/frameworks/nuxt.md"],
    ["/raw/docs/frameworks-hosts/nuxt-server-auto-imports.md/", "/raw/docs/frameworks/nuxt-server-auto-imports.md"],
  ])("redirects %s to the Frameworks section", async (from, to) => {
    const response = await server.fetch(from, { redirect: "manual" });
    expect(response.status).toBe(301);
    expect(new URL(response.headers.get("location") ?? "", "http://localhost").pathname).toBe(to);
  });

  it.each([
    { name: "HTML docs", path: "/docs", status: 200, type: "text/html", content: "<title", accept: "text/html" },
    { name: "raw Markdown", path: "/raw/docs/getting-started.md", status: 200, type: "text/markdown", content: "# Introduction", accept: "text/markdown" },
    { name: "raw Daemon example", path: "/raw/docs/daemon.md", status: 200, type: "text/markdown", content: "```ts [server/daemons/stream-reader.ts]", accept: "text/markdown" },
    { name: "sitemap", path: "/sitemap.xml", status: 200, type: "application/xml", content: "<urlset", accept: "*/*" },
    { name: "HTML 404", path: "/missing-docs-artifact-smoke", status: 404, type: "text/html", content: "Page not found", accept: "text/html" },
    { name: "static logo", path: "/vitehub-logo.svg", status: 200, type: "image/svg+xml", content: "<svg", accept: "*/*" },
    { name: "Markdown twin", path: "/docs/getting-started.md", status: 200, type: "text/markdown", content: "# Introduction", accept: "*/*" },
    { name: "Markdown home", path: "/", status: 200, type: "text/markdown", content: "# The server layer for Vite apps", accept: "text/markdown" },
    { name: "Markdown 404", path: "/missing-docs-artifact-smoke", status: 404, type: "text/markdown", content: "404", accept: "text/markdown" },
  ])("serves $name", async ({ path, status, type, content, accept }) => {
    const response = await server.fetch(path, { headers: { accept } });
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toContain(type);
    expect(await response.text()).toContain(content);
  });

  it("scopes the Daemon and Workflow landing matrices without filtering the full support page", async () => {
    async function matrixRows(path: string) {
      const response = await server.fetch(path, { headers: { accept: "text/html" } });
      expect(response.status).toBe(200);
      const html = await response.text();
      return [...html.matchAll(/<tr\b[^>]*\bdata-row="([^"]+)"/g)].map((match) => match[1]);
    }

    expect(await matrixRows("/docs/daemon")).toEqual(["daemon"]);
    expect(await matrixRows("/docs/workflow")).toEqual(["workflow"]);
    expect(await matrixRows("/docs/hosts/support-matrix")).toEqual(expect.arrayContaining(["workflow", "schedule", "workspace"]));
  });

  it("writes one _redirects rule for each path, as Cloudflare rejects a second one", () => {
    const sources = readFileSync(resolve(docsRoot, ".output/public/_redirects"), "utf8")
      .split("\n")
      .map(line => line.trim().split(/\s+/)[0])
      .filter(source => source && !source.startsWith("#"));
    expect(sources).toContain("/docs/server-primitives/kv/");
    expect(sources.filter((source, index) => sources.indexOf(source) !== index)).toEqual([]);
  });

  it("scopes the Workspace landing matrix without changing the site-wide matrix", async () => {
    async function matrixRows(path: string) {
      const response = await server.fetch(path, { headers: { accept: "text/html" } });
      expect(response.status).toBe(200);
      const html = await response.text();
      return [...html.matchAll(/<tr\b[^>]*\bdata-row="([^"]+)"/g)].map((match) => match[1]);
    }

    expect(await matrixRows("/docs/workspace")).toEqual(["workspace"]);
    expect(await matrixRows("/docs/frameworks-hosts/support-matrix")).toEqual(
      expect.arrayContaining(["runtime-helpers", "workspace", "blob"]),
    );
  });

  it.each(["/docs/server-primitives/kv", "/docs/server-primitives/kv/"])("redirects the removed page %s to its new page", async (path) => {
    let location = path;
    for (let hop = 0; hop < 3 && location.startsWith("/docs/server-primitives/"); hop++) {
      const response = await server.fetch(location, { headers: { accept: "text/html" }, redirect: "manual" });
      expect(response.status).toBe(301);
      location = new URL(response.headers.get("location") ?? "", "http://localhost").pathname;
    }
    expect(location).toBe("/docs/kv");
  });

  it.each([
    ["/docs/sandbox/server-api", "/docs/sandbox/tasks"],
    ["/docs/sandbox/server-api/", "/docs/sandbox/tasks"],
    ["/raw/docs/sandbox/server-api.md", "/raw/docs/sandbox/tasks.md"],
  ])("redirects %s to the renamed Sandbox Tasks page", async (from, to) => {
    const response = await server.fetch(from, { redirect: "manual" });
    expect(response.status).toBe(301);
    expect(new URL(response.headers.get("location") ?? "", "http://localhost").pathname).toBe(to);
  });

  it.each([
    ["/docs/capabilities/cost.md", "/raw/docs/agents/capabilities/budget.md", "# Budget"],
    ["/docs/concepts/workspace-vs-source.md/", "/raw/docs/workspace/concepts.md", "# Workspace"],
    ["/forms.md", "/raw/docs/forms.md", "# Forms"],
    ["/docs/guides/codex-sdk.md", "/raw/docs/agents/codex-sdk.md", "# Run the Codex SDK in production with ViteHub"],
    ["/docs/workflows.md", "/raw/docs/workflow.md", "# Workflows"],
    ["/docs/workflows/get-started.md", "/raw/docs/workflow/get-started.md", "# Start your first Workflow"],
    ["/docs/workflows/diagnostics.md", "/raw/docs/workflow/diagnostics.md", " diagnostics"],
    ["/docs/workflows/diagnostics/workflow_r0001.md", "/raw/docs/workflow/diagnostics/workflow_r0001.md", "# WORKFLOW_R0001"],
    ...[
      ["", "Hosts"],
      ["/cloudflare", "Cloudflare"],
      ["/deno", "Deno"],
      ["/netlify", "Netlify"],
      ["/node-instances", "Several Node instances"],
      ["/node-self-hosted", "Node and self-hosted"],
      ["/production", "Prepare a production deployment"],
      ["/redirects", "Redirect to one canonical address"],
      ["/sitemap", "Serve a sitemap and robots.txt"],
      ["/support-matrix", "Runtime and host support"],
      ["/vercel", "Vercel"],
    ].map(([page, title]) => [`/docs/frameworks-hosts${page}.md`, `/raw/docs/hosts${page}.md`, `# ${title}`] as const),
  ])("redirects %s to Markdown in one hop", async (path, expectedTarget, heading) => {
    const options = { headers: { accept: "*/*" }, redirect: "manual" } as const;
    const redirect = await server.fetch(path, options);
    expect(redirect.status).toBe(301);
    const target = new URL(redirect.headers.get("location") ?? "", "http://localhost").pathname;
    expect(target).toBe(expectedTarget);

    const markdown = await server.fetch(target, options);
    expect(markdown.status).toBe(200);
    expect(markdown.headers.get("content-type")).toContain("text/markdown");
    expect(await markdown.text()).toContain(heading);
  });

  it("serves the OpenAPI document", async () => {
    const response = await server.fetch("/openapi.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ openapi: "3.1.0" });
  });

  it("server-renders the color mode button", async () => {
    const response = await server.fetch("/docs/getting-started", { headers: { accept: "text/html" } });
    expect(await response.text()).toContain(`aria-label="Switch to dark mode"`);
  });

  it("advertises only a released CMS starter on the public landing page", async () => {
    const response = await server.fetch("/cms", { headers: { accept: "text/html" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("walkthrough.mp4");
    expect(html).not.toContain("Local checkout preview");
    const archive = resolve(docsRoot, ".output/public/examples/cms.zip");
    if (cmsAvailability(false) === "preview") {
      expect(existsSync(archive)).toBe(false);
      expect(html).toContain("See the CLI");
      expect(html).toContain("The starter ships in an upcoming release.");
      expect(html).not.toMatch(/Download cms.zip|--from cms.zip|Copy setup command|npx create-vitehub@/);
    } else {
      expect(existsSync(archive)).toBe(true);
      expect(html).toContain("Download cms.zip");
      expect(html).toContain("--from cms.zip");
    }
  });

  it("server-renders only the Content support row on the CMS landing page", async () => {
    const response = await server.fetch("/docs/cms", { headers: { accept: "text/html" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(Array.from(html.matchAll(/<tr[^>]*\bdata-row="([^"]+)"/g), (match) => match[1])).toEqual(["content"]);
  });

  it.each([
    { path: "/docs/sandbox", filtered: true },
    { path: "/docs/frameworks-hosts/support-matrix", filtered: false },
  ])("renders the expected Sandbox matrix scope on $path", async ({ path, filtered }) => {
    const response = await server.fetch(path, { headers: { accept: "text/html" } });
    expect(response.status).toBe(200);
    const rows = [...(await response.text()).matchAll(/<tr\b[^>]*\bdata-row="([^"]+)"/g)]
      .map((match) => match[1]);
    if (filtered) expect(rows).toEqual(["sandbox"]);
    else expect(rows).toEqual(expect.arrayContaining(["sandbox", "kv", "blob"]));
  });

  it.each([
    ["text/markdown", "text/markdown"],
    ["text/html, text/markdown;q=0.5", "text/html"],
  ])("negotiates prerendered pages for %s", async (accept, contentType) => {
    const response = await server.fetch("/docs/getting-started", { headers: { accept } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(contentType);
    expect(response.headers.get("vary")?.toLowerCase()).toContain("accept");
    if (contentType === "text/markdown") expect(await response.text()).toMatch(/^# Introduction/);
  });

  it("server-renders Markdown with the prose components", async () => {
    const response = await server.fetch("/docs/getting-started", { headers: { accept: "text/html" } });
    const html = await response.text();
    const content = html.slice(html.indexOf(`class="comark-content"`), html.indexOf(`class="vh-product-footer`));
    expect(content).toMatch(/<a href="\/docs\/[^"]+"/);
  });

  it.each([
    ["/docs/blob", ["blob"]],
    ["/docs/hosts/support-matrix", expect.arrayContaining(["blob", "kv", "agent"])],
  ])("server-renders the intended support matrix rows on %s", async (path, rows) => {
    const response = await server.fetch(path, { headers: { accept: "text/html" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(Array.from(html.matchAll(/<tr\b[^>]*\bdata-row="([^"]+)"/g), (match) => match[1])).toEqual(rows);
  });

  it("serves a prerendered robots.txt before the Worker for AhrefsBot", async () => {
    const robots = readFileSync(resolve(docsRoot, ".output/public/robots.txt"), "utf8");
    const config: unknown = JSON.parse(readFileSync(resolve(docsRoot, ".output/server/wrangler.json"), "utf8"));
    expect(config).toMatchObject({ assets: { run_worker_first: expect.arrayContaining(["!/robots.txt"]) } });
    expect(robots).toMatch(/^User-agent: \*\s*\n(?:Content-Signal: [^\n]+\n)?Allow: \/\s*$/m);
    expect(robots).toMatch(/^Sitemap: https:\/\/vitehub\.dev\/sitemap\.xml\s*$/m);

    const response = await server.fetch("/robots.txt", {
      headers: { "user-agent": "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe(robots);
  });

  it("negotiates Markdown for the examples page without intercepting example assets", async () => {
    const response = await server.fetch("/examples", { headers: { accept: "text/markdown" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/markdown");
  });

  it("serves the Agent project and caches its hashed snapshot part immutably", async () => {
    const snapshotDir = "_tutorials/snapshots";
    const part = readdirSync(resolve(docsRoot, ".output/public", snapshotDir))
      .find(name => /^playground-templates-agent--agent\.[a-f0-9]{12}\.0\.bin$/.test(name));
    expect(part).toBeDefined();
    const snapshot = await server.fetch(`/${snapshotDir}/${part}`);
    await snapshot.body?.cancel();
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get("cache-control")).toMatch(/\bmax-age=31536000\b/);
    expect(snapshot.headers.get("cache-control")).toMatch(/\bimmutable\b/);

    const manifest = await server.fetch("/_tutorials/projects/templates-agent--agent.json");
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("cache-control") ?? "").not.toMatch(/\bimmutable\b/);
    expect(await manifest.json()).toMatchObject({ schemaVersion: 1, page: "/templates/agent", id: "agent" });
  });

  it.each([
    ["/api/_docs/search.json", "application/json"],
    ["/api/_docs/page/docs/kv.json", "application/json"],
    ["/api/_docs/landing-demo/kv.json", "application/json"],
    ["/images/learn-workspace-light.webp", "image/webp"],
    ["/og/vitehub.png", "image/png"],
    ["/examples/email-labeller.svg", "image/svg+xml"],
  ])("serves %s directly from the asset store", async (path, type) => {
    const response = await server.fetch(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(type);
    expect(response.headers.get("vary")?.toLowerCase().split(/\s*,\s*/) ?? []).not.toContain("accept");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(readFileSync(resolve(docsRoot, `.output/public${path}`)));
  });

  it.each(["/api/_docs/page/docs/kv/index.json", "/api/_docs/page/docs/kv"])("resolves %s in the Worker", async (path) => {
    const options = { headers: { accept: "application/json" } };
    const response = await server.fetch(path, options);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const canonical = await server.fetch("/api/_docs/page/docs/kv.json", options);
    expect(await response.json()).toEqual(await canonical.json());
  });

  it("keeps JSON errors for missing docs pages", async () => {
    const response = await server.fetch("/api/_docs/page/docs/missing-artifact-smoke.json", {
      headers: { accept: "application/json" },
    });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.text()).toContain("Page not found");
  });

  it.each(["/examples", "/api/_docs/page/docs/kv.json"])("permanently redirects %s with a trailing slash", async (path) => {
    const response = await server.fetch(`${path}/?source=artifact`, { redirect: "manual" });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(`${path}?source=artifact`);
  });
});
