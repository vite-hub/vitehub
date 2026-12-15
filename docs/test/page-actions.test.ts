import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { docsMarkdownLinks } from "@vite-hub/docs";
import { describe, expect, it } from "vitest";
import config from "../nuxt.config";

const docsRoot = resolve(import.meta.dirname, "..");
const site = { name: "ViteHub", url: "https://vitehub.dev" };
const docsMcpUrl = "https://vitehub.dev/mcp";
const docsMcpServerName = "vitehub";

function read(path: string) {
  return readFileSync(resolve(docsRoot, path), "utf8");
}

describe("docs page actions", () => {
  it("names the ViteHub site and MCP server in the docs options", () => {
    expect(config.docs?.site).toMatchObject(site);
    expect(config.docs?.mcp).toEqual({ name: docsMcpServerName, guide: "/docs/console/mcp" });
  });

  it("shows the page actions on article and landing pages", () => {
    for (const page of [
      "../packages/docs/runtime/app/components/DocsArticle.vue",
      "../packages/docs/runtime/app/components/DocsLanding.vue",
    ]) {
      expect(read(page)).toContain("<DocsPageHeaderLinks />");
    }
  });

  it("documents the page actions and the separate MCP setup menu", () => {
    const guide = read("content/docs/getting-started/markdown-pages.md");
    const [actions, setup] = guide.split("## Set up MCP");
    const page = docsMarkdownLinks(site, "/docs/kv");

    expect(actions).toContain("**Copy page**");
    for (const label of ["View as Markdown", "Copy Markdown URL", "Open in ChatGPT", "Open in Claude", "Set up MCP"]) {
      expect(actions).toContain(`| ${label} |`);
    }
    for (const label of ["Copy MCP server URL", "Add to Cursor", "Add to VS Code", "Set up other AI tools"]) {
      expect(setup).toContain(`| ${label} |`);
      expect(actions).not.toContain(`| ${label} |`);
    }
    expect(actions).toContain(page.markdownUrl);
    expect(actions).toContain(page.prompt);
    expect(setup).toContain(docsMcpUrl);
    expect(setup).toContain("](/docs/console/mcp)");
  });

  it("uses the generated MCP endpoint and server name in every setup snippet", () => {
    const guide = read("content/docs/console/mcp.md");
    const endpoints = [...guide.matchAll(/https:\/\/vitehub\.dev\/mcp\b[^\s"'`)]*/g)].map(
      (match) => match[0],
    );

    expect(endpoints.length).toBeGreaterThanOrEqual(6);
    expect(new Set(endpoints)).toEqual(new Set([docsMcpUrl]));
    expect(guide).toContain(`claude mcp add --transport http ${docsMcpServerName} ${docsMcpUrl}`);
    expect(guide).toContain(`codex mcp add ${docsMcpServerName} --url ${docsMcpUrl}`);
    expect(guide).toContain(`[mcp_servers.${docsMcpServerName}]`);
    expect(guide).toContain(`"serverUrl": "${docsMcpUrl}"`);
    expect(guide).toMatch(/```json \[\.vscode\/mcp\.json\]\n\s*\{\n\s*"servers": \{/);
    expect(guide).toMatch(/```json \[\.cursor\/mcp\.json\]\n\s*\{\n\s*"mcpServers": \{/);
  });
});
