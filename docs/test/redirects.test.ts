import type { Nuxt } from "nuxt/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerDocsRedirects } from "../modules/vitehub-docs/index";
import { createDocsRedirectRouteRules, workerMarkdownTwinRedirects, workerRawMarkdownRedirects } from "../modules/vitehub-docs/redirects";

const navigateToMock = vi.fn((target: { path: string, hash: string }, options?: { replace?: boolean }) => ({ target, options }));
let legacyFragmentsImports = 0;

vi.mock("#imports", () => ({
  defineNuxtRouteMiddleware: <T extends (...args: never[]) => unknown>(handler: T) => handler,
  navigateTo: navigateToMock,
}));

vi.mock("~~/modules/vitehub-docs/legacy-fragments", async () => {
  legacyFragmentsImports++;
  return await import("../modules/vitehub-docs/legacy-fragments");
});

const legacyFragmentMiddleware = (await import("../app/middleware/docs-legacy-fragments.global")).default as unknown as (
  to: { path: string, hash: string },
) => Promise<unknown>;

beforeEach(() => {
  navigateToMock.mockClear();
});

describe("docs redirects registration", () => {
  it.each([
    ["/docs/capabilities/cost", "/docs/agents/capabilities/budget"],
    ["/docs/concepts/workspace-vs-source", "/docs/workspace/concepts"],
    ["/docs/nuxt/database/runtime-api", "/docs/database/server-api"],
    ["/docs/ui/code-views", "/docs/ui/code-view"],
  ])("keeps the HTML redirect for %s in route rules and serves its Markdown aliases in the Worker", (from, to) => {
    const rules = createDocsRedirectRouteRules();
    expect(rules[from]).toEqual({ redirect: { status: 301, to } });
    expect(rules[`${from}.md`]).toBeUndefined();
    expect(workerMarkdownTwinRedirects.get(`${from}.md`)).toBe(`/raw${to}.md`);
    expect(workerRawMarkdownRedirects.get(`/raw${from}.md`)).toBe(`/raw${to}.md`);
  });

  it.each([
    ["/docs/runtime", "/docs/reference/runtime"],
    ["/docs/runtime/context", "/docs/reference/context"],
    ["/docs/reference/runtime-context", "/docs/reference/context"],
    ["/docs/runtime/diagnostics", "/docs/development/runtime-diagnostics"],
    ["/docs/runtime/diagnostics/runtime_duration_invalid", "/docs/development/runtime-diagnostics/runtime_duration_invalid"],
    ["/docs/runtime/diagnostics/runtime_event_listener_name_invalid", "/docs/development/runtime-diagnostics/runtime_event_listener_name_invalid"],
    ["/docs/development/diagnostics/runtime_duration_invalid", "/docs/development/runtime-diagnostics/runtime_duration_invalid"],
  ])("keeps the Markdown twin for %s in Markdown", (from, to) => {
    const rules = createDocsRedirectRouteRules();
    expect(rules[from]).toEqual({ redirect: { status: 301, to } });
    expect(rules[`${from}.md`]).toEqual({
      redirect: { status: 301, to: `/raw${to}.md` },
    });
    expect(workerRawMarkdownRedirects.get(`/raw${from}.md`)).toBe(`/raw${to}.md`);
  });

  it.each([
    ["channels", "agent-channels"],
    ["channel-attachments-forms", "attachments-and-forms"],
    ["channel-conversations", "conversations"],
    ["channel-hooks", "hooks"],
    ["channel-messages", "messages"],
    ["channel-replay", "replay"],
    ["channel-webhooks", "webhooks"],
  ])("keeps the Markdown twin for %s in Markdown", (from, to) => {
    expect(createDocsRedirectRouteRules()[`/docs/agents/${from}.md`]).toEqual({
      redirect: { status: 301, to: `/raw/docs/channels/${to}.md` },
    });
  });

  it.each([
    ["agent-presets", "/docs/presets/inheritance"],
    ["ui", "/docs/ui/agent-ui"],
    ["web-chat", "/docs/ui/web-chat"],
  ])("redirects the page and Markdown URLs for %s", (slug, to) => {
    const from = `/docs/agents/${slug}`;
    const raw = `/raw${to}.md`;
    const rules = createDocsRedirectRouteRules();
    expect(rules[from]).toEqual({ redirect: { status: 301, to } });
    expect(rules[`${from}.md`]).toEqual({ redirect: { status: 301, to: raw } });
    expect(workerRawMarkdownRedirects.get(`/raw${from}.md`)).toBe(raw);
  });

  it("stores HTTP 301 redirects in nitro.routeRules while omitting them from client routes and route-rules template", () => {
    const hooks = new Map<string, Array<(...args: unknown[]) => unknown>>();
    const existingRule = { headers: { "X-Custom": "1" } };
    const nuxtOptions = {
      nitro: {
        routeRules: {
          "/blog": existingRule,
        } as Record<string, unknown>,
      },
      routeRules: {} as Record<string, unknown>,
    };
    const fakeNuxt = {
      options: nuxtOptions,
      hook(name: string, callback: (...args: unknown[]) => unknown) {
        const list = hooks.get(name) ?? [];
        list.push(callback);
        hooks.set(name, list);
      },
    } as unknown as Nuxt;

    const rules = createDocsRedirectRouteRules();
    registerDocsRedirects(fakeNuxt, rules);

    const nitroRules = nuxtOptions.nitro.routeRules;
    expect(nitroRules["/docs/server-primitives/kv"]).toEqual({ redirect: { status: 301, to: "/docs/kv" } });
    expect(nitroRules["/forms"]).toEqual({ redirect: { status: 301, to: "/docs/forms" } });
    expect(nitroRules["/forms.md"]).toEqual({ redirect: { status: 301, to: "/raw/docs/forms.md" } });
    expect(nitroRules["/blog"]).toBe(existingRule);
    expect(Object.keys(nitroRules).length).toBe(Object.keys(rules).length);

    const routeEntries = [
      { route: "/**", data: { ssr: true } },
      { route: "/blog", data: existingRule },
      ...Object.entries(rules)
        .filter(([path]) => path !== "/blog")
        .map(([route, data]) => ({ route, data })),
    ];
    const routeRulesMatcher = {
      get routes() {
        return routeEntries;
      },
    };
    const fakeNitro = {
      options: { routeRules: nitroRules },
      routing: { routeRules: routeRulesMatcher },
    };

    for (const callback of hooks.get("nitro:init") ?? []) callback(fakeNitro);
    for (const callback of hooks.get("modules:done") ?? []) callback();

    const pages = [
      { path: "/docs/kv", file: "/app/pages/docs/[...slug].vue" },
      { path: "/docs/server-primitives/kv", file: "/node_modules/nuxt/dist/pages/runtime/component-stub.mjs" },
      { path: "/forms", file: "/node_modules/nuxt/dist/pages/runtime/component-stub.mjs" },
      { path: "/blog", file: "/node_modules/nuxt/dist/pages/runtime/component-stub.mjs" },
    ];
    for (const callback of hooks.get("pages:extend") ?? []) callback(pages);

    expect(pages.map(page => page.path)).toEqual(["/docs/kv", "/blog"]);

    let routesSeenByTemplate: Array<{ route: string }> = [];
    const routeRulesTemplate = {
      filename: "route-rules.mjs",
      getContents: () => {
        routesSeenByTemplate = [...routeRulesMatcher.routes];
        return "export const hasRedirects = false;";
      },
    };
    for (const callback of hooks.get("app:templates") ?? []) callback({ templates: [routeRulesTemplate] });

    expect(routeRulesTemplate.getContents()).toBe("export const hasRedirects = false;");
    expect(routesSeenByTemplate.map(entry => entry.route)).toEqual(["/**", "/blog"]);
    expect(routeRulesMatcher.routes).toHaveLength(routeEntries.length);
  });
});

describe("docs legacy fragment middleware", () => {
  it("skips the fragment map for empty hashes and links outside the docs", async () => {
    expect(await legacyFragmentMiddleware({ path: "/docs/console", hash: "" })).toBeUndefined();
    expect(await legacyFragmentMiddleware({ path: "/docs/console", hash: "#" })).toBeUndefined();
    expect(await legacyFragmentMiddleware({ path: "/playground", hash: "#code=shared" })).toBeUndefined();
    expect(legacyFragmentsImports).toBe(0);
    expect(navigateToMock).not.toHaveBeenCalled();
  });

  it("lazy-loads the fragment map and redirects legacy bookmarks when a hash is present", async () => {
    await legacyFragmentMiddleware({ path: "/docs/console/", hash: "#site-access-without-auth" });
    expect(legacyFragmentsImports).toBe(1);
    expect(navigateToMock).toHaveBeenCalledWith(
      { path: "/docs/console/site-access", hash: "#how-the-app-checks-a-visit" },
      { replace: true },
    );

    navigateToMock.mockClear();
    await legacyFragmentMiddleware({ path: "/docs/database/configure", hash: "#apply-migrations" });
    expect(navigateToMock).toHaveBeenCalledWith(
      { path: "/docs/database/migrations", hash: "#apply-migrations" },
      { replace: true },
    );

    navigateToMock.mockClear();
    expect(await legacyFragmentMiddleware({ path: "/docs/console", hash: "#unknown-heading" })).toBeUndefined();
    expect(navigateToMock).not.toHaveBeenCalled();
  });

  it("redirects the old Markdown Templates migration bookmark to the syntax changes heading", async () => {
    await legacyFragmentMiddleware({ path: "/docs/markdown-template", hash: "#migrate-existing-templates" });
    expect(navigateToMock).toHaveBeenLastCalledWith(
      { path: "/docs/markdown-template/migrate", hash: "#syntax-changes" },
      { replace: true },
    );
  });
});
