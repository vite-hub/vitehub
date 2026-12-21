import { describe, expect, it, vi } from "vitest";
import { checkExampleLinks, fetchWithRetry } from "../scripts/example-links.mjs";

describe("public example link checks", () => {
  it("classifies project URLs, default branches, and the start path of a template with its own repository", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => new Response(
      String(input).startsWith("https://api.github.com/repos/") && !String(input).includes("/contents/")
        ? JSON.stringify({ default_branch: "main" })
        : "ok",
      { status: 200 },
    ));
    const result = await checkExampleLinks([
      { name: "Project", kind: "project", status: "published", action: { to: "https://github.com/vite-hub/project" } },
      { name: "Template", kind: "template", status: "published", source: "https://github.com/vite-hub/template", startPath: "app/index.ts" },
      { name: "Pending", kind: "project", status: "pending", action: {} },
    ], { attempts: 1, fetchImpl });

    expect(result.failures).toEqual([]);
    expect(result.checks.map(({ category }) => category)).toEqual([
      "catalog-url",
      "default-branch",
      "template-source",
      "default-branch",
      "start-path",
    ]);
    expect(result.checks.at(-1)?.url).toBe("https://api.github.com/repos/vite-hub/template/contents/app/index.ts?ref=main");
  });

  it("checks the folder and start path of a template in the ViteHub repository", async () => {
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));
    const result = await checkExampleLinks([
      {
        name: "Agent",
        kind: "template",
        status: "published",
        source: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent",
        startPath: "server/agents/assistant.ts",
      },
      { name: "Broken", kind: "template", status: "published", source: "https://github.com/vite-hub/vitehub/blob/main/README.md", startPath: "a.ts" },
    ], { attempts: 1, fetchImpl });

    expect(result.checks.map(({ category, url }) => ({ category, url }))).toEqual([
      { category: "template-source", url: "https://github.com/vite-hub/vitehub/tree/main/templates/nuxt/agent" },
      { category: "start-path", url: "https://api.github.com/repos/vite-hub/vitehub/contents/templates/nuxt/agent/server/agents/assistant.ts?ref=main" },
      { category: "template-source", url: "https://github.com/vite-hub/vitehub/blob/main/README.md" },
    ]);
    expect(result.failures).toEqual([
      expect.objectContaining({ name: "Broken", category: "template-source", message: "source is not a GitHub repository or a GitHub tree URL of a folder" }),
    ]);
  });

  it("reports repositories without a default branch", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => new Response(
      String(input).startsWith("https://api.github.com/") ? "{}" : "ok",
      { status: 200 },
    ));
    const result = await checkExampleLinks([
      { name: "Project", kind: "project", status: "published", action: { to: "https://github.com/vite-hub/project" } },
    ], { attempts: 1, fetchImpl });

    expect(result.failures).toEqual([
      expect.objectContaining({ category: "default-branch", message: "response has no default_branch" }),
    ]);
  });

  it("checks optional published example websites", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => new Response(
      String(input).startsWith("https://api.github.com/repos/")
        ? JSON.stringify({ default_branch: "main", is_template: false })
        : "ok",
      { status: 200 },
    ));
    const result = await checkExampleLinks([
      { name: "Project", kind: "project", status: "published", action: { to: "https://github.com/vite-hub/project" }, website: "https://project.example" },
    ], { attempts: 1, fetchImpl });

    expect(result.failures).toEqual([]);
    expect(result.checks.map(({ category, url }) => ({ category, url }))).toEqual([
      { category: "catalog-url", url: "https://github.com/vite-hub/project" },
      { category: "website", url: "https://project.example" },
      { category: "default-branch", url: "https://api.github.com/repos/vite-hub/project" },
    ]);
  });

  it("checks the repository reached through a redirected project URL", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      if (String(input) === "https://www.github.com/vite-hub/project") {
        const response = new Response("ok", { status: 200 });
        Object.defineProperty(response, "url", { value: "https://github.com/vite-hub/moved" });
        return response;
      }
      return new Response(JSON.stringify({ default_branch: "main" }), { status: 200 });
    });
    const result = await checkExampleLinks([
      { name: "Project", kind: "project", status: "published", action: { to: "https://www.github.com/vite-hub/project" } },
    ], { attempts: 1, fetchImpl });

    expect(result.failures).toEqual([]);
    expect(result.checks.map(({ category, url }) => ({ category, url }))).toEqual([
      { category: "catalog-url", url: "https://www.github.com/vite-hub/project" },
      { category: "default-branch", url: "https://api.github.com/repos/vite-hub/moved" },
    ]);
  });

  it("checks the website of a template", async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => new Response(
      String(input) === "https://api.github.com/repos/vite-hub/template" ? JSON.stringify({ default_branch: "main" }) : "ok",
      { status: 200 },
    ));
    const result = await checkExampleLinks([
      { name: "Template", kind: "template", status: "published", source: "https://github.com/vite-hub/template", startPath: "app/index.ts", website: "https://template.example" },
    ], { attempts: 1, fetchImpl });

    expect(result.failures).toEqual([]);
    expect(result.checks.map(({ category }) => category)).toEqual(["template-source", "website", "default-branch", "start-path"]);
  });

  it("continues auditing after a malformed catalog URL", async () => {
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));
    const result = await checkExampleLinks([
      { name: "Malformed", kind: "project", status: "published", action: { to: "not a URL" } },
      { name: "Later", kind: "project", status: "published", action: { to: "https://example.com/later" } },
    ], { attempts: 1, fetchImpl });

    expect(result.failures).toEqual([
      expect.objectContaining({ category: "catalog-url", name: "Malformed" }),
    ]);
    expect(result.checks).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("times out, retries, and reports the final request error", async () => {
    const fetchImpl = vi.fn((_input: string | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));

    await expect(fetchWithRetry("https://example.test", {
      attempts: 2,
      fetchImpl,
      timeoutMs: 5,
    })).rejects.toThrow("https://example.test");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
