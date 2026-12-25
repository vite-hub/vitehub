import { describe, expect, it } from "vitest";

import { changedLines, rewriteHostConfig } from "../app/utils/host-config";
import type { HostConfigs } from "../app/utils/host-config";

describe("rewriteHostConfig", () => {
  const code = [
    "import { vitehub } from 'vite-hub'",
    "import { env } from 'vite-hub/env'",
    "",
    "vitehub({",
    "  host: 'node',",
    "  // Two lines",
    "  // of comment",
    "  kv: {",
    "    driver: 'fs-lite', // a { in a comment",
    "    base: '}',",
    "  },",
    "  queue: true,",
    "})",
  ].join("\n");
  const configs: HostConfigs = {
    cloudflare: { options: { kv: { comment: "Workers KV", value: "true" } } },
    netlify: { imports: ["import { env } from 'vite-hub/env'"], options: { kv: { value: "{\n  driver: 'upstash',\n}" } } },
    node: { imports: ["import { env } from 'vite-hub/env'"], options: {} },
    vercel: { options: { queue: { value: "true" } }, remove: ["kv"] },
  };

  it("sets the host, replaces the option and its comment, and drops imports only other hosts use", () => {
    expect(rewriteHostConfig(code, configs, "cloudflare")).toBe([
      "import { vitehub } from 'vite-hub'",
      "",
      "vitehub({",
      "  host: 'cloudflare',",
      "  // Workers KV",
      "  kv: true,",
      "  queue: true,",
      "})",
    ].join("\n"));
  });

  it("keeps the comment when the host gives none, and indents a value of several lines", () => {
    expect(rewriteHostConfig(code, configs, "netlify")).toBe([
      "import { vitehub } from 'vite-hub'",
      "import { env } from 'vite-hub/env'",
      "",
      "vitehub({",
      "  host: 'netlify',",
      "  // Two lines",
      "  // of comment",
      "  kv: {",
      "    driver: 'upstash',",
      "  },",
      "  queue: true,",
      "})",
    ].join("\n"));
  });

  it("removes an option that the host does not need, with its comment lines", () => {
    expect(rewriteHostConfig(code, configs, "vercel")).toBe([
      "import { vitehub } from 'vite-hub'",
      "",
      "vitehub({",
      "  host: 'vercel',",
      "  queue: true,",
      "})",
    ].join("\n"));
  });

  it("adds a missing import after the last one", () => {
    const withoutEnv = code.replace("import { env } from 'vite-hub/env'\n", "");
    expect(rewriteHostConfig(withoutEnv, configs, "netlify")?.split("\n").slice(0, 3)).toEqual([
      "import { vitehub } from 'vite-hub'",
      "import { env } from 'vite-hub/env'",
      "",
    ]);
  });

  it("returns nothing for a host without a config, and fails on a config without the option", () => {
    expect(rewriteHostConfig(code, configs, "deno")).toBeUndefined();
    expect(() => rewriteHostConfig(code.replace("  kv: {", "  store: {"), configs, "cloudflare")).toThrow("`kv`");
  });
});

describe("changedLines", () => {
  it("marks the lines that the rewrite added or changed", () => {
    expect([...changedLines("a\nb\nc\nd", "a\nB\nc\nx\nd")]).toEqual([1, 3]);
    expect([...changedLines("a\nb", "a\nb")]).toEqual([]);
  });
});
