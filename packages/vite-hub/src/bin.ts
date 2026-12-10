#!/usr/bin/env node
import { resolveViteHubCliArgs, runViteHubCliEntrypoint } from "@vite-hub/cli"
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

const args = process.argv.slice(2)
const [namespace, feature, ...featureArgs] = resolveViteHubCliArgs(args).args
const terminator = featureArgs.indexOf("--")
const featureOptions = terminator < 0 ? featureArgs : featureArgs.slice(0, terminator)

const [connectionsCli, choicesCli] = await Promise.all([
  namespace === "connections" ? importOptionalOwner("@vite-hub/connections", () => import("@vite-hub/connections/cli")) : undefined,
  importOptionalOwner("@vite-hub/choices", () => import("@vite-hub/choices/cli")),
])

const kvCli = namespace === "kv" ? await importOptionalOwner("@vite-hub/kv", () => import("@vite-hub/kv/cli")) : undefined

const bundleCli = namespace === "bundle" ? await import("@vite-hub/bundle/cli") : undefined

const contentCli = namespace === "content" && (feature === "infer" || (feature === "check" && featureOptions.includes("--dir")))
  ? await import("@vite-hub/content/cli")
  : undefined
const contentRuntimeFeatures = contentCli?.createContentCliContributor().namespaces.map(namespace => ({
  ...namespace,
  features: namespace.features.filter(command => command.name === feature),
})) ?? []

const secretCli = namespace === "secret" ? await import("@vite-hub/env/cli") : undefined
const secretRuntimeNamespace: ViteHubCliCommandNamespace = {
  description: "Generate and derive app secrets without loading project configuration.",
  features: secretCli?.secretCliFeatures ?? [],
  name: "secret",
}

runViteHubCliEntrypoint({
  args,
  helpNamespaces: {
    database: async () => (await importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/cli")))?.createDbCliContributor()?.namespaces[0],
  },
  loadConfig: (root, command, mode) => loadViteHubCliConfig(root, command, mode, {
    envMetadataOnly: namespace === "env" && feature === "example",
    prepareNuxtTypes: namespace === "email" && feature === "preview",
  }),
  runtimeFeatureGuard: async (namespace, feature, cwd) => {
    if (namespace !== "agent" || (feature !== "emulator" && feature !== "eval" && feature !== "invocations" && feature !== "state")) return true
    const { hasProjectConfig, isAgentCliEnabled, isAgentEmulatorStandalone } = await import("./internal/runtime-feature-guard.ts")
    if (feature === "eval") return !hasProjectConfig(cwd)
    if (feature === "emulator") return isAgentEmulatorStandalone(featureOptions, process.env, cwd)
    return isAgentCliEnabled(cwd)
  },
  runtimeFeatures: [agentRuntimeFeatures, ...connectionsCli?.createConnectionsCliContributor().namespaces ?? [], ...kvCli?.createKVCliContributor().namespaces ?? [], ...contentRuntimeFeatures],
  runtimeNamespaces: [...bundleCli?.bundleCliContributor.namespaces ?? [], ...choicesCli ? [choicesCli.createChoicesCliNamespace()] : [], createSandboxCliNamespace(), secretRuntimeNamespace],
})
