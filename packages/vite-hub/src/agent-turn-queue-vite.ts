import { relative, resolve } from "node:path"

import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { reportViteHubHint } from "@vite-hub/internal/hints"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import { requireOptionalOwner } from "./internal/optional-owners.ts"
import { ownerModules } from "./internal/owner-modules.ts"

import type { Plugin } from "vite"

/**
 * Reports one hint for each Agent Definition of a production build. `vitehub()` adds the plugin only when the host is
 * Vercel, Agents run on a Workflow, and Queue is off. Such a build has no Agent turn queue, so each turn runs in the
 * function that accepted it.
 */
export function agentTurnQueueOffVitePlugin(): Plugin {
  return {
    name: "vite-hub/agent-turn-queue",
    configResolved(config) {
      if (config.command !== "build") return
      const projectRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
      const root = typeof projectRoot === "string" ? resolve(projectRoot) : resolveViteHubProjectRoot(config.root)
      const serverDirs: string[] | undefined = Reflect.get(config, VITEHUB_SERVER_DIRS)
      const agents = requireOptionalOwner(ownerModules.agentVite, "agent").listAgentDefinitionFiles(root, serverDirs?.map(directory => resolve(root, directory)))
      for (const { name, handler } of agents) {
        reportViteHubHint(config, viteHubErrorDiagnostics.VITE_HUB_AGENT_TURN_QUEUE_OFF({ agent: name, sources: [`${relative(root, handler)}:1:1`] }))
      }
    },
  }
}
