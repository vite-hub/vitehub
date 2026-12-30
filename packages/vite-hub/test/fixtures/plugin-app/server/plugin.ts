import { readFileSync } from "node:fs"

import { definePlugin, remoteHook } from "vite-hub/agent-plugins"
import { defineSkills } from "vite-hub/skills"

export const plugin = definePlugin({
  name: "release-tools",
  version: "1.0.0",
  description: "Ship releases of the fixture app.",
  skills: defineSkills({ "release-notes/SKILL.md": readFileSync(new URL("../skills/release-notes/SKILL.md", import.meta.url), "utf8") }),
  mcp: {},
  hooks: { PreToolUse: [remoteHook()] },
})
