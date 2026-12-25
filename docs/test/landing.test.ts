import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { agentPromptMaxLength } from "@vite-hub/ui";
import { H3 } from "h3";
import { array, parse, record, string } from "valibot";
import { describe, expect, it } from "vitest";
import { cmsAvailability } from "../app/components/landing/cms-availability";
import {
  agentStory,
  closing,
  heroHosts,
  heroJobs,
  homeHero,
  installOptions,
  landingCode,
  landingPrimitiveGroups,
  landingPrimitives,
} from "../app/components/landing/content";
import landingCodeHandler from "../server/api/_docs/landing-code.json.get";

const homeMarkdown = readFileSync(resolve(import.meta.dirname, "../content/index.md"), "utf8");
const landingComponent = (name: string) => readFileSync(resolve(import.meta.dirname, "../app/components/landing", name), "utf8");

describe("landing page", () => {
  it("only publishes the CMS download for a verified CLI and runtime", () => {
    expect(cmsAvailability(false, "0.13.0")).toBe("preview");
    expect(cmsAvailability(true, "0.13.0")).toBe("checkout");
    expect(cmsAvailability(false, "1.0.0", null)).toBe("preview");
    expect(cmsAvailability(false, "1.0.0-rc.1", "1.0.0")).toBe("preview");
    expect(cmsAvailability(false, "1.0.1", "1.0.0")).toBe("preview");
    expect(cmsAvailability(false, "1.0.0", "1.0.0")).toBe("released");
    expect(cmsAvailability(true, "1.0.0", "1.0.0")).toBe("released");
  });

  it("offers the agent prompt first, then the package commands", () => {
    expect(installOptions).not.toHaveProperty("skill");
    expect(installOptions.prompt.label).toBe("Prompt");
    expect(installOptions.prompt.text.length).toBeLessThanOrEqual(agentPromptMaxLength);
    expect(installOptions.prompt.text.match(/https?:\/\/[^\s,]+/g)).toEqual(["https://vitehub.dev"]);
    expect(installOptions.prompt.text).toMatch(/new project/);
    expect(installOptions.prompt.text).toMatch(/existing app/);
    expect(installOptions.prompt.text).toContain("show me the plan before editing code");
    expect(installOptions.packages.map((option) => option.value)).toEqual(["pnpm", "npm", "bun", "yarn"]);

    for (const option of installOptions.packages) {
      expect(option.command).toContain("vite-hub");
      expect(option.command).toContain("nitro");
      expect(option.command).not.toContain("@vite-hub/");
    }
    expect(JSON.stringify(installOptions)).not.toMatch(/skills? add/);
  });

  it("shows one route per job and a provider or a gap on each host", () => {
    expect(heroJobs.map((job) => job.id)).toEqual(["kv", "database", "blob", "queue"]);
    expect(heroHosts.map((host) => host.name)).toEqual(["Cloudflare", "Vercel", "Node", "Netlify", "Deno"]);

    for (const job of heroJobs) {
      const code = job.code.join("\n");
      expect(code).toContain(`vite-hub/${job.id}`);
      expect(code).not.toContain("@vite-hub/");
      expect(job.code[job.hot]).toBeDefined();
      for (const host of Object.keys(job.providers)) expect(heroHosts.some((item) => item.name === host)).toBe(true);
    }
    expect(heroJobs.find((job) => job.id === "queue")?.providers).not.toHaveProperty("Netlify");
    expect(heroJobs.find((job) => job.id === "queue")?.providers).not.toHaveProperty("Deno");
  });

  it("labels providers that need app configuration separately from defaults", () => {
    const [kv, database, blob] = heroJobs;
    for (const host of ["Node", "Netlify"] as const) {
      expect(kv?.providers[host]?.default).toBe("fs-lite or an existing Postgres Database");
      expect(kv?.providers[host]?.configure).toBe("Redis or Upstash");
    }
    for (const host of ["Vercel", "Netlify", "Deno"] as const) {
      expect(database?.providers[host]).toEqual({ configure: "Hosted libSQL, D1, or Postgres" });
    }
    expect(blob?.providers.Node).toEqual({ default: "fs", configure: "S3" });
    expect(blob?.providers.Deno).toEqual({ configure: "S3" });
    expect(homeMarkdown).toContain("configure hosted libSQL, D1, or Postgres");
    expect(homeMarkdown).toContain("To use S3 on Node or Deno, configure an S3 store");
  });

  it("highlights the homepage code on the server, one entry per file", async () => {
    const paths = landingCode.map((file) => file.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual([...heroJobs.map((job) => job.path), ...agentStory.files.map((file) => file.path)]);

    const app = new H3().get("/api/_docs/landing-code.json", landingCodeHandler);
    const response = await app.fetch(new Request("https://vitehub.dev/api/_docs/landing-code.json"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const payload = parse(record(string(), array(string())), await response.json());
    expect(Object.keys(payload)).toEqual(paths);
    for (const file of landingCode) {
      expect(payload[file.path]).toHaveLength(file.code.split("\n").length);
      expect(payload[file.path]!.join("")).toContain("<span style=");
    }
  });

  it("builds the Portability pane from theme defaults", () => {
    const portability = landingComponent("Portability.vue");
    expect(portability).not.toMatch(/:ui=|tokenize|\w-\[|\[[\w-]+:[^\]]+\]/);
    expect(portability).toContain("useLandingCode");
    expect(portability).toContain('data-slot="vh-badge"');
    expect(portability).toContain("var(--vh-line-mark)");
    expect(landingComponent("AgentStory.vue")).not.toMatch(/tokenize|:ui=/);
  });

  it("lights the Agent lines that each note explains", () => {
    const paths = agentStory.files.map((file) => file.path);
    expect(paths).toEqual(["server/agents/review.ts", "server/api/reviews.get.ts"]);
    expect(agentStory.notes.map((note) => note.id)).toEqual(["channels", "driver", "workspace", "capabilities", "kv"]);

    for (const note of agentStory.notes) {
      const file = agentStory.files.find((item) => item.path === note.file);
      expect(file, note.id).toBeDefined();
      expect(file!.code[note.line]).toContain(note.id);
      expect((note.lines as readonly number[]).includes(note.line)).toBe(true);
      expect(note.lines.every((line) => file!.code[line] !== undefined)).toBe(true);
      expect(note.doc.to).toMatch(/^\/docs\//);
    }
  });

  it("reads the store the Agent writes from an ordinary route", () => {
    const [agent, route] = agentStory.files.map((file) => file.code.join("\n"));

    expect(agent).toContain('import { browser, kv } from "vite-hub/agent/capabilities"');
    expect(agent).toContain('kv({ mode: "write" })');
    expect(route).toContain('import { kv } from "vite-hub/kv"');
    expect(route).toContain("kv.list()");
    expect(`${agent}\n${route}`).not.toContain("@vite-hub/");
  });

  it("keeps the full set of primitives, each in one band", () => {
    expect(landingPrimitives.map((primitive) => primitive.id)).toEqual([
      "agent",
      "kv",
      "database",
      "blob",
      "queue",
      "workflow",
      "auth",
      "schedule",
      "daemon",
      "workspace",
      "sandbox",
      "env",
      "logs",
      "analytics",
      "content",
      "source",
      "connections",
      "gateways",
      "choices",
      "realtime",
      "browser",
      "shell",
      "channels",
      "web-push",
      "email",
      "forms",
      "flags",
      "payments",
      "rate-limit",
      "quotas",
      "compress",
      "cms",
      "i18n",
      "comments",
      "ui",
      "sync",
      "device",
      "forge",
      "webhooks",
      "mcp",
      "search",
    ]);
    for (const primitive of landingPrimitives) {
      if (primitive.id === "cms") expect(primitive.to).toBe("/cms");
      else expect(primitive.to).toMatch(/^\/docs\//);
      expect(primitive.icon).toMatch(/^i-vitehub-/);
      expect(primitive.text.length).toBeGreaterThan(0);
    }
    const grouped = landingPrimitiveGroups.flatMap((group) => group.ids);
    expect([...grouped].sort()).toEqual(landingPrimitives.map((primitive) => primitive.id).sort());
    for (const group of landingPrimitiveGroups) expect(group.ids.length).toBeLessThanOrEqual(6);
  });

  it("keeps the Markdown twin in the same words", () => {
    const words = [
      homeHero.title,
      homeHero.description,
      installOptions.prompt.text,
      ...installOptions.packages.map((option) => option.command),
      homeHero.start.label,
      homeHero.docs.label,
      homeHero.nuxthub.label,
      agentStory.title,
      agentStory.body,
      ...agentStory.notes.map((note) => note.text),
      closing.title,
      closing.release,
      ...closing.links.map((link) => link.label),
      ...landingPrimitiveGroups.map((group) => group.label),
      ...landingPrimitives.map((primitive) => `[${primitive.name}](${primitive.to})`),
      ...agentStory.notes.map(({ doc }) => `[${doc.label}](${doc.to})`),
    ];
    for (const text of words) expect(homeMarkdown, text).toContain(text);
  });
});
