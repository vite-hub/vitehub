import { defineHandler } from "nitro/h3";

const unsupportedDocsDiscovery = new Set([
  "/.well-known/oauth-protected-resource/mcp",
  "/mcp/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-authorization-server/mcp",
  "/.well-known/openid-configuration/mcp",
  "/mcp/.well-known/openid-configuration",
  "/.well-known/oauth-authorization-server",
]);

export default defineHandler((event) => {
  if (event.method !== "GET" && event.method !== "HEAD") return;
  if (unsupportedDocsDiscovery.has(event.url.pathname)) return new Response(null, { status: 404 });
});
