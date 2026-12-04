#!/usr/bin/env node
import { runViteHubCliEntrypoint } from "@vite-hub/cli"
import { createSandboxCliNamespace } from "./sandbox-cli.ts"
import { loadViteHubCliConfig } from "./internal/cli-config.ts"
import { importOptionalOwner, requireOptionalOwner } from "./internal/optional-owners.ts"

import type { ViteHubCliCommandNamespace } from "@vite-hub/internal/cli"

const agentRuntimeFeatures: ViteHubCliCommandNamespace = {
  features: [{
    name: "eval",
    run: async (args, context) => requireOptionalOwner(await importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/cli")), "agent").runAgentEvalWithoutConfig(args, context),
  }, {
    name: "emulator",
    run: async (args, context) => requireOptionalOwner(await importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/internal/agent-emulator-cli")), "agent").runAgentEmulatorCli(args, context),
  }, {
    name: "invocations",
    run: async (args, context) => {
      const cli = requireOptionalOwner(await importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/internal/agent-invocations-cli")), "agent")
      const { readAgentJournalPostgres, readAgentJournalStateUrl } = await import("./internal/runtime-feature-guard.ts")
      const stateUrl = await readAgentJournalStateUrl(context.rootDir, context.env)
      return cli.runAgentInvocationsCli(args, {
        ...context,
        journalPostgres: async () => await readAgentJournalPostgres(context.rootDir, context.env),
        ...(stateUrl ? { stateUrl } : {}),
      })
    },
  }, {
    name: "state",
    run: async (args, context) => {
      const cli = requireOptionalOwner(await importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/internal/agent-state-cli")), "agent")
      return cli.runAgentStateCli(args, context)
    },
  }],
  name: "agent",
}

const [connectionsCli, choicesCli] = await Promise.all([
  process.argv[2] === "connections" ? importOptionalOwner("@vite-hub/connections", () => import("@vite-hub/connections/cli")) : undefined,
  importOptionalOwner("@vite-hub/choices", () => import("@vite-hub/choices/cli")),
])

const kvCli = process.argv[2] === "kv" ? await importOptionalOwner("@vite-hub/kv", () => import("@vite-hub/kv/cli")) : undefined

const bundleCli = process.argv[2] === "bundle" ? await import("@vite-hub/bundle/cli") : undefined

const contentArgs = process.argv.slice(4)
const contentTerminator = contentArgs.indexOf("--")
const contentCli = process.argv[2] === "content" && process.argv[3] === "check" && contentArgs.slice(0, contentTerminator < 0 ? undefined : contentTerminator).includes("--dir")
  ? await import("@vite-hub/content/cli")
  : undefined
const contentRuntimeFeatures = contentCli?.createContentCliContributor().namespaces.map(namespace => ({
  ...namespace,
  features: namespace.features.filter(feature => feature.name === "check"),
})) ?? []

const secretCli = process.argv[2] === "secret" ? await import("@vite-hub/env/cli") : undefined
const secretRuntimeNamespace: ViteHubCliCommandNamespace = {
  description: "Generate and derive app secrets without loading project configuration.",
  features: secretCli?.secretCliFeatures ?? [],
  name: "secret",
}

runViteHubCliEntrypoint({
  helpNamespaces: {
    database: async () => (await importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/cli")))?.createDbCliContributor()?.namespaces[0],
  },
  loadConfig: (root, command, mode) => loadViteHubCliConfig(root, command, mode, {
    prepareNuxtTypes: process.argv[2] === "email" && process.argv[3] === "preview",
  }),
  runtimeFeatureGuard: async (namespace, feature, cwd) => {
    if (namespace !== "agent" || (feature !== "emulator" && feature !== "eval" && feature !== "invocations" && feature !== "state")) return true
    const { hasProjectConfig, isAgentCliEnabled, isAgentEmulatorStandalone } = await import("./internal/runtime-feature-guard.ts")
    if (feature === "eval") return !hasProjectConfig(cwd)
    if (feature === "emulator") return isAgentEmulatorStandalone(process.argv.slice(4), process.env, cwd)
    return isAgentCliEnabled(cwd)
  },
  runtimeFeatures: [agentRuntimeFeatures, ...connectionsCli?.createConnectionsCliContributor().namespaces ?? [], ...kvCli?.createKVCliContributor().namespaces ?? [], ...contentRuntimeFeatures],
  runtimeNamespaces: [...bundleCli?.bundleCliContributor.namespaces ?? [], ...choicesCli ? [choicesCli.createChoicesCliNamespace()] : [], createSandboxCliNamespace(), secretRuntimeNamespace],
})
