import { H3 } from "h3";
import { describe, expect, it } from "vitest";
import { createDocsRedirectRouteRules } from "../modules/vitehub-docs/redirects";
import canonicalUrl, { getCanonicalRedirect } from "../server/middleware/canonical-url";

function redirect(url: string, method = "GET") {
  return getCanonicalRedirect({ method, url: new URL(url) });
}

describe("canonical page URLs", () => {
  it("moves www pages to the apex host and keeps the path and query", () => {
    expect(redirect("https://www.vitehub.dev/")).toBe("https://vitehub.dev/");
    expect(redirect("https://www.vitehub.dev/docs/queue?lane=agents")).toBe("https://vitehub.dev/docs/queue?lane=agents");
    expect(redirect("http://www.vitehub.dev/docs/kv/")).toBe("https://vitehub.dev/docs/kv");
  });

  it("removes a trailing slash on the same host", () => {
    expect(redirect("https://vitehub.dev/docs/queue/")).toBe("/docs/queue");
    expect(redirect("https://vitehub.dev/docs/queue//?a=1")).toBe("/docs/queue?a=1");
  });

  it("leaves canonical URLs and other methods alone", () => {
    expect(redirect("https://vitehub.dev/")).toBeUndefined();
    expect(redirect("https://vitehub.dev/docs/queue")).toBeUndefined();
    expect(redirect("https://vitehub.dev/mcp/", "POST")).toBeUndefined();
  });

  it.each(["context", "events", "helpers"])("keeps cached redirects to the old Runtime %s guide working", (page) => {
    const rules = createDocsRedirectRouteRules();
    const target = `/docs/reference/${page}`;
    for (const from of [`/docs/reference/runtime-${page}`, `/docs/runtime/${page}`]) {
      expect(rules[from]?.redirect.to).toBe(target);
      expect(redirect(`https://vitehub.dev/raw${from}.md`)).toBe(`/raw${target}.md`);
    }
    expect(rules[target]).toBeUndefined();
    expect(redirect(`https://vitehub.dev/raw${target}.md`)).toBeUndefined();
  });

  it.each([
    ["/docs/sandbox/server-api", "/docs/sandbox/tasks"],
    ["/docs/sandbox/server-api/", "/docs/sandbox/tasks"],
    ["/raw/docs/sandbox/server-api.md", "/raw/docs/sandbox/tasks.md"],
    ["/raw/docs/frameworks-hosts/nuxt.md", "/raw/docs/frameworks/nuxt.md"],
    ["/raw/docs/frameworks-hosts/nuxt-server-auto-imports.md/", "/raw/docs/frameworks/nuxt-server-auto-imports.md"],
  ])("permanently redirects the renamed page %s", async (from, to) => {
    const app = new H3().use(canonicalUrl);
    const response = await app.request(`https://vitehub.dev${from}?ref=docs`);
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(`${to}?ref=docs`);
  });

  it("answers a duplicate URL with a permanent redirect", async () => {
    const app = new H3().use(canonicalUrl).get("/docs/queue", () => "page");
    const response = await app.request("https://www.vitehub.dev/docs/queue/?a=1");
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("https://vitehub.dev/docs/queue?a=1");
    expect(await (await app.request("https://vitehub.dev/docs/queue")).text()).toBe("page");
  });
});
