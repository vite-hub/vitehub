import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { agentPromptProblems } from "@vite-hub/ui";
import { describe, expect, it } from "vitest";
import {
  agentStory,
  closing,
  heroHosts,
  heroJobs,
  homeHero,
  installOptions,
  landingPrimitiveGroups,
  landingPrimitives,
} from "../app/components/landing/content";

const homeMarkdown = readFileSync(resolve(import.meta.dirname, "../content/index.md"), "utf8");

describe("landing page", () => {
  it("offers the agent prompt first, then the package commands", () => {
    expect(installOptions.prompt.label).toBe("Prompt");
    expect(agentPromptProblems(installOptions.prompt.text), installOptions.prompt.text).toEqual([]);
    expect(installOptions.prompt.text).toMatch(/ https:\/\/vitehub\.dev\/docs\/getting-started\/first-server-primitive$/);
    expect(installOptions.packages.map((option) => option.value)).toEqual(["pnpm", "npm", "bun", "yarn"]);

    for (const option of installOptions.packages) {
      expect(option.command).toContain("vite-hub");
      expect(option.command).toContain("nitro");
      expect(option.command).not.toContain("@vite-hub/");
    }
    // The landing has no skill command. The skill pages in the docs still have one.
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
    // Queue has no provider on Netlify or Deno, so the pane says it is not supported.
    expect(heroJobs.find((job) => job.id === "queue")?.providers).not.toHaveProperty("Netlify");
    expect(heroJobs.find((job) => job.id === "queue")?.providers).not.toHaveProperty("Deno");
  });

  it("lights the Agent lines that each note explains", () => {
    const paths = agentStory.files.map((file) => file.path);
    expect(paths).toEqual(["server/agents/review.ts", "server/api/reviews.get.ts"]);
    expect(agentStory.notes.map((note) => note.id)).toEqual(["channels", "driver", "workspace", "capabilities", "kv"]);

    for (const note of agentStory.notes) {
      const file = agentStory.files.find((item) => item.path === note.file);
      expect(file, note.id).toBeDefined();
      // The note's number sits on the line that names its field, and that line is one of the lines it lights.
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
      "workspace",
      "sandbox",
      "env",
      "logs",
      "content",
      "source",
      "connections",
      "gateways",
      "choices",
      "realtime",
      "browser",
      "shell",
      "channels",
      "email",
      "forms",
      "rate-limit",
      "cms",
      "i18n",
      "comments",
      "ui",
      "sync",
      "device",
      "forge",
      "webhooks",
      "mcp",
    ]);
    for (const primitive of landingPrimitives) {
      expect(primitive.to).toMatch(/^\/docs\//);
      // The ViteHub set, as in the docs sidebar and the Console.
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
    ];
    for (const text of words) expect(homeMarkdown, text).toContain(text);
  });
});
