import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { findDocsPage } from "@vite-hub/docs";
import { createDocsManifest, createDocsParser, toRawMarkdown } from "@vite-hub/docs/server";
import { describe, expect, it } from "vitest";
import { landingDemos } from "../app/utils/landing-demo";
import { expandCapabilityTools } from "../modules/vitehub-docs/capability-references";
import { expandLandingDemos } from "../modules/vitehub-docs/landing-demo-markdown";
import parser from "../modules/vitehub-docs/parser";
import config from "../nuxt.config";

const docsRoot = resolve(import.meta.dirname, "..");
const siteUrl = "https://vitehub.dev";

describe("ViteHub raw Markdown", () => {
  it("has no serialized product feature items outside code blocks in the full agent content", async () => {
    const parse = createDocsParser();
    for (const file of globSync("content/**/*.md", { cwd: docsRoot })) {
      const raw = toRawMarkdown(readFileSync(resolve(docsRoot, file), "utf8"), { siteUrl });
      if (!raw.includes("product-feature-item")) continue;
      const { nodes } = await parse(raw);
      const visit = (node: (typeof nodes)[number]): void => {
        if (typeof node === "string") {
          expect(node, file).not.toMatch(/:{2,}product-feature-item\s*\{/);
          return;
        }
        const [tag, , ...children] = node;
        if (tag === "pre") return;
        expect(tag, file).not.toBe("product-feature-item");
        children.forEach(visit);
      };
      nodes.forEach(visit);
    }
  }, 30_000);

  it("keeps the documentation learning paths readable without the navigation component", () => {
    const raw = toRawMarkdown(readFileSync(resolve(docsRoot, "content/docs/index.md"), "utf8"), { siteUrl });
    expect(raw).not.toContain("docs-learning-paths");
    for (const path of ["getting-started", "getting-started/server-primitives", "agents", "ui", "getting-started/build-and-deploy", "reference"]) {
      expect(raw).toContain(`(https://vitehub.dev/docs/${path})`);
    }
  });

  it("expands generated Capability tool contracts before the package conversion", () => {
    const source = expandCapabilityTools([
      "---",
      "title: Database",
      "---",
      "::agent-capability-tools{name=\"db\" variant=\"read\"}",
      "::",
    ].join("\n"), {
      "db.read": {
        tools: [{
          description: "Run one read-only query.",
          inputSchema: { properties: { statement: { type: "string" } }, type: "object" },
          name: "db_query",
        }],
      },
    });
    const raw = toRawMarkdown(source, { siteUrl });

    expect(raw).toContain("#### `db_query`");
    expect(raw).toContain("Run one read-only query.");
    expect(raw).toContain('"statement"');
    expect(raw).not.toContain("agent-capability-tools");
  });

  it("points agents at the rendered page when a Capability has no generated contract", () => {
    const source = "::agent-capability-tools{name=\"missing\"}\n::";
    expect(expandCapabilityTools(source, {})).toBe("_Agent-visible tool contract is available on the rendered documentation page._");
  });

  it("keeps a hero saved by the Markdown editor and stops at its closing fence", () => {
    const heading = '::product-hero{install="vitehub add content"}\n## Write together\n\nRead [the guide](/docs).\n\n';
    const demo = ':landing-demo{name="cms"}\n::';
    expect(expandLandingDemos(heading + demo)).toBe(heading + "::");
    const separate = heading + "::\n\n::another\n" + demo;
    expect(expandLandingDemos(separate)).toBe(separate);
  });

  it("uses the same CMS hero copy in the rich page and the agent Markdown", async () => {
    const dir = resolve(docsRoot, "content");
    const landing = findDocsPage(await createDocsManifest({ dir, base: "/docs" }), "/docs/cms");
    if (!landing) throw new Error("Missing CMS page");
    const source = readFileSync(resolve(dir, landing.page.file), "utf8");
    const page = await createDocsParser(parser)(source);
    const hero = page.nodes.find(node => Array.isArray(node) && node[0] === "product-hero");
    expect(hero).toMatchObject({
      2: ["template", { name: "headline" }, "Write Markdown together and publish from ViteHub."],
      3: ["template", { name: "tagline" }, "Edit a draft in the ", ["a", { href: "/cms" }, "CMS demo"], ". Store your own drafts in Blob or GitHub."],
      4: ["landing-demo", { name: "cms" }],
    });
    const raw = toRawMarkdown(await config.docs!.rawMarkdown!(source, landing.page), { siteUrl });
    expect(raw.match(/Write Markdown together and publish from ViteHub\./g)).toHaveLength(1);
    expect(raw).toContain("[CMS demo](https://vitehub.dev/cms)");
    expect(raw).not.toContain(":landing-demo");
  });

  it("rewrites landing demos and Capability tools through the raw Markdown option", async () => {
    const manifest = await createDocsManifest({ dir: resolve(docsRoot, "content"), base: "/docs" });
    const landing = findDocsPage(manifest, "/docs/database");
    if (!landing) throw new Error("Database landing is missing from the docs manifest.");
    const source = [
      '::product-hero{tagline="Query SQL tables"}',
      '  :landing-demo{name="database"}',
      "::",
      "",
      '::agent-capability-tools{name="db" variant="read"}',
      "::",
    ].join("\n");
    const raw = await config.docs?.rawMarkdown?.(source, landing.page);

    expect(raw).toContain('::product-hero{tagline="Query SQL tables"}');
    expect(raw).toContain("#### `db_query`");
    expect(raw).not.toContain(":landing-demo");
    expect(raw).not.toContain("::agent-capability-tools");
  });

  it("expands both landing examples and Capability tools through the docs options", async () => {
    const dir = resolve(docsRoot, "content");
    const { sections } = await createDocsManifest({ dir, base: "/docs" });
    const page = sections.find(({ id }) => id === "sync")?.pages.find(({ id }) => id === "index");
    expect(page).toBeDefined();
    if (!page) throw new Error("Sync landing page is missing");
    const source = `${readFileSync(resolve(dir, page.file), "utf8")}\n\n::agent-capability-tools{name="papercuts"}\n::\n`;
    const raw = toRawMarkdown(await config.docs!.rawMarkdown!(source, page), { siteUrl });

    expect(raw).not.toContain(":landing-demo");
    for (const { code } of landingDemos.sync.files) expect(raw).toContain(code);
    expect(raw).not.toContain("agent-capability-tools");
    expect(raw).toContain("#### `report_papercut`");
  });
});
