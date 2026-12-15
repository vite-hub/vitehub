import { H3 } from "nitro/h3";
import { describe, expect, it } from "vitest";
import discovery from "../server/middleware/mcp-discovery";

const app = new H3().use(discovery).use(() => "next handler");

describe("public docs MCP discovery", () => {
  it.each([
    "/.well-known/oauth-protected-resource/mcp",
    "/mcp/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-authorization-server/mcp",
    "/.well-known/openid-configuration/mcp",
    "/mcp/.well-known/openid-configuration",
    "/.well-known/oauth-authorization-server",
  ])("returns an empty 404 before fetching assets or rendering %s", async (path) => {
    for (const method of ["GET", "HEAD"]) {
      const response = await app.request(`https://vitehub.dev${path}?source=mcp`, { method });
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    }
  });

  it.each([
    ["GET", "/mcp"],
    ["POST", "/mcp"],
    ["GET", "/.well-known/skills/index.json"],
    ["GET", "/.well-known/oauth-protected-resource/mcp/account"],
    ["GET", "/.well-known/oauth-authorization-server/api/auth"],
    ["GET", "/api/auth/.well-known/openid-configuration"],
    ["OPTIONS", "/.well-known/oauth-protected-resource/mcp"],
  ])("leaves %s %s to its own handler", async (method, path) => {
    const response = await app.request(`https://vitehub.dev${path}`, { method });
    expect(await response.text()).toBe("next handler");
  });
});
