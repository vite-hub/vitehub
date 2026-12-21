import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import { runViteHubCli } from "../../packages/cli/src/index.ts";
import { initTemplates, type InitTemplate } from "../../packages/cli/src/setup/init-template.ts";
import { examples, packageManagers, publishedTemplates, templateCommand, templatePrompt, type Example } from "../app/data/examples";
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
        status: "pending",
        action: {
          kind: "source",
          label: "Source unavailable",
        },
        builtWith: ["Daemon", "Queue", "Browser", "Schedule", "Channels", "Database", "Blob", "Forms", "KV", "Rate Limit", "UI"],
      }),
      expect.objectContaining({
        name: "vitehub.fyi",
        kind: "template",
        status: "pending",
        action: {
          kind: "use",
          label: "Template unavailable",
        },
        startPath: "server/daemons/firehose.ts",
      }),
      expect.objectContaining({
        name: "Agent",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent",
        startPath: "server/agents/assistant.ts",
        deploy: "pnpm exec vitehub deploy --host cloudflare",
        browser: true,
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/agent-template.png" }),
      }),
      expect.objectContaining({
        name: "Dashboard",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/dashboard",
        startPath: "server/auth.ts",
        deploy: "pnpm exec vitehub deploy --host cloudflare",
        browser: true,
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/dashboard-template.png" }),
      }),
      expect.objectContaining({
        name: "Jobs",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/jobs",
        startPath: "server/workflows/review.ts",
        deploy: "pnpm exec vitehub deploy --host cloudflare",
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/jobs-template.png" }),
      }),
      expect.objectContaining({
        name: "CMS",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/cms",
        startPath: "server/content.ts",
        deploy: "pnpm exec vitehub deploy --host cloudflare",
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/cms-template.png" }),
      }),
      expect.objectContaining({
        name: "Starter",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/vite/starter",
        startPath: "server/api/visits.post.ts",
        deploy: "pnpm exec vitehub deploy --host cloudflare",
        preview: expect.objectContaining({ kind: "screenshot", src: "/examples/starter-template.png" }),
      }),
      expect.objectContaining({
        name: "Calories",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/calories",
        startPath: "server/agents/calories/agent.ts",
        deploy: "pnpm run deploy",
      }),
      expect.objectContaining({
        name: "Email labeller",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/email-labeller",
        startPath: "labeller.config.ts",
        deploy: "pnpm run deploy",
      }),
      expect.objectContaining({
        name: "My Pull Requests",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/my-pull-requests",
        startPath: "app/pages/index.vue",
        deploy: "pnpm exec vitehub deploy --host cloudflare",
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

  it("uses source actions for Projects, and the names of vitehub init --template for Templates", () => {
    type Project = Extract<Example, { kind: "project" }>;
    type PublishedProject = Extract<Project, { status: "published" }>;
    type Template = Extract<Example, { kind: "template" }>;

    expectTypeOf<Project["action"]["kind"]>().toEqualTypeOf<"source">();
    expectTypeOf<PublishedProject["action"]["to"]>().toEqualTypeOf<string>();
    expectTypeOf<Extract<Template, { status: "published" }>["slug"]>().toEqualTypeOf<InitTemplate>();
    expectTypeOf<Template["startPath"]>().toEqualTypeOf<string>();
  });

  it("lists the same templates as vitehub init --template", () => {
    expect(publishedTemplates().map(template => template.slug).sort()).toEqual([...initTemplates].sort());
  });

  it("plans an app in an empty folder from the command of every template, for each package manager", async () => {
    const cwd = await mkdtemp(resolve(tmpdir(), "vitehub-template-commands-"));
    try {
      for (const template of publishedTemplates()) {
        for (const packageManager of packageManagers) {
          const command = templateCommand(template.slug, packageManager);
          const [, args] = /^(?:pnpm|bun) create vitehub@latest (.+)$/.exec(command) ?? /^npm create vitehub@latest -- (.+)$/.exec(command) ?? [];
          expect(args, command).toBeDefined();
          let stdout = "";
          let stderr = "";
          const exitCode = await runViteHubCli({
            args: ["init", ...args!.split(" "), "--dry-run", "--json"],
            cwd,
            stderr: { write: chunk => (stderr += String(chunk)) },
            stdout: { write: chunk => (stdout += String(chunk)) },
          });
          expect(exitCode, `${command}\n${stderr}`).toBe(0);
          expect(JSON.parse(stdout), command).toMatchObject({ mode: "create", status: "planned", template: template.slug });
        }
      }
      expect(await readdir(cwd)).toEqual([]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 30_000);

  it("gives every template a page with its command, its first file, and its deploy command", () => {
    for (const template of publishedTemplates()) {
      const page = readFileSync(resolve(docsRoot, "content/templates", `${template.slug}.md`), "utf8");
      for (const packageManager of packageManagers) expect(page, template.slug).toContain(templateCommand(template.slug, packageManager));
      expect(page, template.slug).toContain(templatePrompt(template));
      expect(page, template.slug).toContain(`\`${template.startPath}\``);
      expect(page, template.slug).toContain(template.deploy);
      expect(page.includes("layout: playground") && page.includes("start: true"), template.slug).toBe(template.browser === true);
      expect(existsSync(resolve(docsRoot, "public/templates", template.slug))).toBe(false);
    }
  });

  it("lists every template with its command in llms.txt", () => {
    const section = config.docs?.llms?.sections?.find(({ title }) => title === "Templates");
    expect(section?.links.map(({ href }) => href)).toEqual(publishedTemplates().map(template => `https://vitehub.dev/raw/templates/${template.slug}.md`));
    for (const template of publishedTemplates()) {
      expect(section?.links.find(({ href }) => href.endsWith(`/${template.slug}.md`))?.description).toContain(templateCommand(template.slug, "pnpm", true));
    }
  });

  it("copies the command and the agent prompt from each template, and opens a browser template with a full page load", () => {
    const catalog = readFileSync(resolve(docsRoot, "app/components/ExampleCatalog.vue"), "utf8");
    const command = readFileSync(resolve(docsRoot, "app/components/TemplateCommand.vue"), "utf8");
    expect(catalog).toMatch(/:to="`\/templates\/\$\{example\.slug\}`"\s+external/);
    expect(command).toContain('label="Use template"');
    expect(command).toContain('label="Copy for your agent"');
    expect(command).toContain(':value="templatePrompt(template)"');
  });

  it("keeps the old examples hub while giving each catalog its own page", () => {
    const hub = readFileSync(resolve(docsRoot, "app/pages/examples.vue"), "utf8");

    expect(hub).toContain('to: "/projects"');
    expect(hub).toContain('to: "/templates"');
    expect(hub).toContain("Projects and templates");
  });
});
