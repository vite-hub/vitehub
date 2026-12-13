import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import { examples, type Example } from "../app/data/examples";
import config from "../nuxt.config";

const docsRoot = resolve(import.meta.dirname, "..");

describe("examples catalog", () => {
  it("exposes separate project and template catalogs through primary navigation", () => {
    expect(existsSync(resolve(docsRoot, "app/pages/examples.vue"))).toBe(true);
    expect(existsSync(resolve(docsRoot, "app/pages/projects.vue"))).toBe(true);
    expect(existsSync(resolve(docsRoot, "app/pages/templates.vue"))).toBe(true);

    expect(config.docs?.start?.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Projects", to: "/projects" }),
      expect.objectContaining({ label: "Templates", to: "/templates" }),
    ]));
    expect(config.docs?.sitemap).toEqual(expect.arrayContaining(["/examples", "/projects", "/templates"]));
  });

  it("publishes available examples while retaining future candidates", () => {
    expect(examples).toEqual([
      expect.objectContaining({
        name: "Drop",
        kind: "project",
        status: "published",
        action: {
          kind: "source",
          label: "View source",
          to: "https://github.com/vite-hub/drop",
        },
        builtWith: ["Auth", "Database", "Blob", "KV", "Rate Limit", "Browser", "Schedule"],
        website: "https://drop.vitehub.dev",
      }),
      expect.objectContaining({
        name: "vitehub.fyi",
        kind: "project",
        status: "published",
        action: {
          kind: "source",
          label: "View source",
          to: "https://github.com/vite-hub/vitehub-fyi",
        },
        builtWith: ["Daemon", "Queue", "Browser", "Schedule", "Channels", "Database", "Blob", "Forms", "KV", "Rate Limit", "UI"],
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/tidepool.jpg" }),
      }),
      expect.objectContaining({
        name: "vitehub.fyi",
        kind: "template",
        status: "published",
        action: {
          kind: "use",
          label: "Use template",
          to: "https://github.com/vite-hub/vitehub-fyi/generate",
        },
        startPath: "server/daemons/firehose.ts",
      }),
      expect.objectContaining({
        name: "Agent",
        kind: "template",
        status: "published",
        action: {
          kind: "open",
          label: "Open in browser",
          to: "/templates/agent",
        },
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent",
        command: "pnpm dlx vite-hub init my-agent --template agent",
        startPath: "server/agents/assistant.ts",
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/agent-template.png" }),
      }),
      expect.objectContaining({
        name: "Dashboard",
        kind: "template",
        status: "published",
        action: {
          kind: "open",
          label: "Open in browser",
          to: "/templates/dashboard",
        },
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/dashboard",
        command: "pnpm dlx vite-hub init my-dashboard --template dashboard",
        startPath: "server/auth.ts",
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/dashboard-template.png" }),
      }),
      expect.objectContaining({
        name: "Calories",
        kind: "template",
        status: "published",
        action: {
          kind: "use",
          label: "Use template",
          to: "https://github.com/vite-hub/calories/generate",
        },
        startPath: "server/agents/calories/agent.ts",
      }),
      expect.objectContaining({
        name: "Email labeller",
        kind: "template",
        status: "published",
        action: {
          kind: "use",
          label: "Use template",
          to: "https://github.com/vite-hub/email-labeller/generate",
        },
        startPath: "labeller.config.ts",
      }),
      expect.objectContaining({
        name: "My Pull Requests",
        kind: "template",
        status: "published",
        action: {
          kind: "use",
          label: "Use template",
          to: "https://github.com/vite-hub/my-pull-requests/generate",
        },
        startPath: "app/pages/index.vue",
      }),
      expect.objectContaining({
        name: "Nuxt Agent",
        kind: "template",
        status: "pending",
        action: {
          kind: "use",
          label: "Template unavailable",
        },
        builtWith: ["Agent Definitions", "MCP", "Workspaces", "Channels", "Rate Limit", "Workflow"],
        startPath: "server/agents/nuxt/agent.ts",
      }),
      expect.objectContaining({
        name: "Babysitter",
        kind: "project",
        status: "pending",
        action: { kind: "source", label: "Source unavailable" },
        builtWith: ["Agent Definitions", "Schedule"],
      }),
    ]);
  });

  it("gives every available app an honest preview and resolves local screenshots", () => {
    for (const example of examples) {
      if (example.status !== "published") continue;
      expect(example.preview.alt).not.toBe("");
      if (example.preview.kind === "screenshot") {
        expect(existsSync(resolve(docsRoot, "public", example.preview.src.slice(1)))).toBe(true);
        expect(new URL(example.preview.source).hostname).toBe("github.com");
      } else {
        expect(example.preview.alt).toContain("App mockup");
      }
    }
  });

  it("uses source actions for Projects and use actions with a start path for Templates", () => {
    type Project = Extract<Example, { kind: "project" }>;
    type PublishedProject = Extract<Project, { status: "published" }>;
    type Template = Extract<Example, { kind: "template" }>;

    expectTypeOf<Project["action"]["kind"]>().toEqualTypeOf<"source">();
    expectTypeOf<PublishedProject["action"]["to"]>().toEqualTypeOf<string>();
    expectTypeOf<Template["action"]["kind"]>().toEqualTypeOf<"use" | "open">();
    expectTypeOf<Template["startPath"]>().toEqualTypeOf<string>();
  });

  it("opens a browser template with a full page load at a playground page of the docs", () => {
    const catalog = readFileSync(resolve(docsRoot, "app/components/ExampleCatalog.vue"), "utf8");
    expect(catalog).toMatch(/:to="example\.action\.to"\s+external/);
    for (const example of examples) {
      if (example.status !== "published" || example.action.kind !== "open") continue;
      const page = readFileSync(resolve(docsRoot, "content", `${example.action.to.slice(1)}.md`), "utf8");
      expect(page).toContain("layout: playground");
      expect(page).toContain("start: true");
      expect(existsSync(resolve(docsRoot, "public", example.action.to.slice(1)))).toBe(false);
    }
  });

  it("keeps the old examples hub while giving each catalog its own page", () => {
    const hub = readFileSync(resolve(docsRoot, "app/pages/examples.vue"), "utf8");

    expect(hub).toContain('to: "/projects"');
    expect(hub).toContain('to: "/templates"');
    expect(hub).toContain("Projects and templates");
  });
});
