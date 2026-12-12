import { acceptsMarkdown } from "vite-hub/content/markdown";
import { appendResponseHeader, defineEventHandler, getCookie, getRequestHeader, getRequestURL, setResponseHeader } from "h3";
import { docsSidebarCollapses, docsTutorialNavigationCookie, findDocsPage } from "@vite-hub/docs";
import { getRouteRules, useRuntimeConfig } from "nuxt/server";
import manifest from "#docs/manifest";

type CloudflareAssets = {
  fetch: (request: Request) => Promise<Response>;
};

function isString(value: unknown): value is string {
  return Object.prototype.toString.call(value) === "[object String]";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]";
}

function isCloudflareAssets(value: unknown): value is CloudflareAssets {
  return typeof value === "object" && value !== null && "fetch" in value && typeof value.fetch === "function";
}

function getCloudflareAssets(value: unknown) {
  if (!isRecord(value) || !isRecord(value.env)) return;
  const assets = value.env.ASSETS;
  return isCloudflareAssets(assets) ? assets : undefined;
}

function isAgentUserAgent(userAgent: string | undefined, configured: unknown) {
  if (!userAgent || !Array.isArray(configured)) return false;
  const haystack = userAgent.toLowerCase();
  return configured.some((value): value is string => isString(value) && haystack.includes(value.toLowerCase()));
}

export function shouldServePrerenderedAsset(input: {
  accept?: string;
  method: string;
  userAgent?: string;
  userAgents?: unknown;
}) {
  return (input.method === "GET" || input.method === "HEAD")
    && !acceptsMarkdown(input.accept ?? null)
    && !isAgentUserAgent(input.userAgent, input.userAgents);
}

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname.replace(/\/+$/, "");
  const page = findDocsPage(manifest, path)?.page;
  const collapses = path === "/playground" || /^\/learn\/[^/]+$/.test(path) || (!!page && docsSidebarCollapses(page));
  if (collapses) {
    setResponseHeader(event, "Cache-Control", "private, no-store");
    appendResponseHeader(event, "Vary", "Cookie");
    if (getCookie(event, docsTutorialNavigationCookie) === "true") return;
  }

  const assets = getCloudflareAssets(event.req.runtime?.cloudflare);
  const agentDiscovery = useRuntimeConfig(event).agentDiscovery;
  const userAgents = isRecord(agentDiscovery) ? agentDiscovery.userAgents : undefined;
  if (!assets || !shouldServePrerenderedAsset({
    accept: getRequestHeader(event, "accept"),
    method: event.method,
    userAgent: getRequestHeader(event, "user-agent"),
    userAgents,
  })) return;

  const response = await assets.fetch(event.req);
  if (response.status !== 404) {
    const headers = new Headers(response.headers);
    const vary = new Set((headers.get("Vary") ?? "").split(",").map(value => value.trim()).filter(Boolean));
    headers.set("Vary", [...vary.add("Accept").add("User-Agent")].join(", "));
    for (const [name, value] of Object.entries(getRouteRules(event).headers ?? {})) headers.set(name, value);
    if (collapses) {
      headers.set("Cache-Control", "private, no-store");
      headers.append("Vary", "Cookie");
      setResponseHeader(event, "Vary", headers.get("Vary")!);
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
});
