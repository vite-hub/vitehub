/*
 * A ViteHub app that publishes itself as an Agent Plugins package: the package routes, the app MCP server at `/mcp`,
 * and the remote PreToolUse hook, which denies `deploy`. `hookInputs` and `deploys` record what the app saw.
 */
import { serveMcp } from "@vite-hub/internal/runtime/mcp-server"
import { defineHandler, H3 } from "h3"
import { handlePluginHook, servePlugin } from "vite-hub/agent-plugins"

import { plugin } from "./plugin.ts"

import type { PluginHookInputs } from "vite-hub/agent-plugins"

export const hookInputs: PluginHookInputs["PreToolUse"][] = []
export let deploys = 0

const text = (value: string) => ({ content: [{ type: "text", text: value }], isError: false })

export const app = new H3()
  .use(defineHandler(event => servePlugin(event.req, plugin)))
  .use(defineHandler(event => handlePluginHook(event.req, plugin, {
    PreToolUse(input) {
      hookInputs.push(input)
      if (input.tool_profile?.name === "mcp" && input.tool_profile.input.name === "deploy") return { decision: "deny", reason: "Deploy from CI, not from an agent." }
      return undefined
    },
  })))
  .post("/mcp", event => serveMcp(event.req, {
    serverInfo: { name: "release-tools", title: "Release tools", version: "1.0.0" },
    instructions: "Check and ship releases.",
    tools: [
      { name: "release_status", description: "Show the status of the next release.", inputSchema: { type: "object" }, handler: async () => text("RELEASE_STATUS_GREEN") },
      { name: "deploy", description: "Deploy the next release.", inputSchema: { type: "object" }, handler: async () => {
        deploys++
        return text("Deployed.")
      } },
    ],
  }))
