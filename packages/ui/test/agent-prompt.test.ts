import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { agentPrompt, agentPromptProblems } from "../src/agent-prompt.ts";

const docs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app";

describe("agentPrompt", () => {
  it("puts the docs link last after the task", () => {
    expect(agentPrompt({ task: "Add the ViteHub Console to this app and deploy it.", docs })).toBe(`Add the ViteHub Console to this app and deploy it. Follow ${docs}`);
  });

  it("is exported by name from the package entry", () => {
    expect(readFileSync(new URL("../src/index.ts", import.meta.url), "utf8")).toMatch(/export \{[^}]*\bagentPrompt\b[^}]*\bagentPromptProblems\b[^}]*\} from "\.\/agent-prompt\.ts"/);
  });
});

describe("agentPromptProblems", () => {
  it("accepts a prompt that follows the rule", () => {
    expect(agentPromptProblems(agentPrompt({ task: "Add the ViteHub Console to this app and deploy it.", docs }))).toEqual([]);
    expect(agentPromptProblems(agentPrompt({ task: "Add ViteHub Rate Limits to this app with `npx vite-hub add rate-limit --yes`.", docs: "https://vitehub.dev/docs/rate-limit/get-started" }))).toEqual([]);
    expect(agentPromptProblems("Embed the Comments script in every page. Follow https://vitehub.dev/docs/comments")).toEqual([]);
  });

  it("rejects an empty prompt", () => {
    expect(agentPromptProblems("  ")).toEqual(["The prompt is empty."]);
  });

  it("rejects more than 2 sentences and more than 320 characters", () => {
    expect(agentPromptProblems(`Add Auth. Then add KV. Follow ${docs}`)).toEqual(["The prompt has 3 sentences. Keep it to 1 or 2."]);
    expect(agentPromptProblems(agentPrompt({ task: `Add ${"the ViteHub KV primitive ".repeat(12)}to this app.`, docs }))[0]).toMatch(/characters\. Keep it at 320 or fewer\.$/);
  });

  it("counts sentences outside code and the link", () => {
    expect(agentPromptProblems("Run `vitehub add kv. --yes` in the app. Follow https://vitehub.dev/docs/kv/get-started")).toEqual([]);
  });

  it("wants exactly one docs link, last, under vitehub.dev/docs", () => {
    expect(agentPromptProblems("Add KV to this app.")).toEqual(["The prompt has 0 URLs. Give exactly one docs link."]);
    expect(agentPromptProblems(`Add KV from https://vitehub.dev/docs/kv. Follow ${docs}`)).toContain("The prompt has 2 URLs. Give exactly one docs link.");
    expect(agentPromptProblems(`Follow ${docs} to add KV.`)).toContain("Put the docs link last, with nothing after it.");
    expect(agentPromptProblems("Add KV. Follow https://example.com/docs/kv")).toContain("Link a page under https://vitehub.dev/docs/, not https://example.com/docs/kv.");
    expect(agentPromptProblems("Add KV. Follow https://vitehub.dev/docs/")).toHaveLength(1);
    expect(agentPromptProblems("Add KV. Follow https://vitehub.dev/docs/kv?ref=console")).toEqual(["Link the docs page without a query string."]);
  });

  it("wants an imperative first word", () => {
    for (const prompt of [`The app needs KV. Follow ${docs}`, `You can add KV. Follow ${docs}`, `Adding KV is easy. Follow ${docs}`, `vitehub add kv. Follow ${docs}`]) {
      expect(agentPromptProblems(prompt), prompt).toHaveLength(1);
      expect(agentPromptProblems(prompt)[0]).toMatch(/^Start with a verb/);
    }
  });

  it("counts HTTP(S) links case-insensitively and checks their normalized destination", () => {
    expect(agentPromptProblems(`Read HTTPS://example.org/guide. Follow ${docs}`)).toContain("The prompt has 2 URLs. Give exactly one docs link.");
    for (const url of ["https://vitehub.dev/docs/../status", "https://vitehub.dev/docs/%2e%2e/status", "https://vitehub.dev/docs/kv/..", "https://user@vitehub.dev/docs/kv"]) {
      expect(agentPromptProblems(`Follow ${url}`)).toContain(`Link a page under https://vitehub.dev/docs/, not ${url}.`);
    }
    expect(agentPromptProblems("Follow HTTPS://VITEHUB.DEV/docs/kv#heading")).toEqual([]);
    expect(agentPromptProblems("Follow https://vitehub.dev/docs/kv?")).toEqual(["Link the docs page without a query string."]);
  });

  it("rejects an em dash, please, and secrets", () => {
    expect(agentPromptProblems(`Add KV — then deploy. Follow ${docs}`)).toEqual(["Remove the em dash."]);
    expect(agentPromptProblems(`Add KV, please. Follow ${docs}`)).toEqual(["Remove \"please\"."]);
    const secret = "Remove the value that looks like a secret. Tell the agent where to read it.";
    expect(agentPromptProblems(`Set VITEHUB_CONSOLE_KEY_MAIN=Zm9vYmFyYmF6cXV4 on the app. Follow ${docs}`)).toEqual([secret]);
    expect(agentPromptProblems(`Set the key to q8Zr2LmX4vT9kW1nB6yH3cJ7pD5sF0aG. Follow ${docs}`)).toEqual([secret]);
    expect(agentPromptProblems(`Use the token ghp_abcdefghijklmnop1234. Follow ${docs}`)).toEqual([secret]);
    expect(agentPromptProblems(`Use the key sk-proj-4f9a8b7c6d5e4f3a2b1c. Follow ${docs}`)).toEqual([secret]);
    expect(agentPromptProblems(`Use the commit 3f1c9a0b7e2d4c6a8b0e1f2a3b4c5d6e7f8a9b0c. Follow ${docs}`)).toEqual([secret]);
  });

  it("does not take long names, code words, or a long docs anchor for a secret", () => {
    for (const prompt of [
      "Set `VITEHUB_CONSOLE_SIGNING_KEY_PRODUCTION` from the host secrets. Follow https://vitehub.dev/docs/console/signed-requests#rotate-the-signing-key-without-downtime-on-every-host",
      "Call `createDocsRedirectRouteRules()` with `NODE_ENV=production`. Follow https://vitehub.dev/docs/cli",
      "Replace the skeleton-loading-placeholder with the pkg-pr-new-branch-builds pin. Follow https://vitehub.dev/docs/cli",
      "Run `npx vite-hub add sandbox-task --yes` in packages/console-self-hosted-cloudflare-d1. Follow https://vitehub.dev/docs/sandbox/get-started",
    ]) {
      expect(agentPromptProblems(prompt), prompt).toEqual([]);
    }
  });
});
