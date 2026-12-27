#!/usr/bin/env node
import { resolveViteHubCliArgs, runViteHubCliEntrypoint } from "@vite-hub/cli"

import type { ViteHubCliCommandNamespace, ViteHubCliContext } from "@vite-hub/internal/cli"

const args = process.argv.slice(2)
const [namespace, feature, ...featureArgs] = resolveViteHubCliArgs(args).args

if (namespace === "-v" || namespace === "--version") {
  runViteHubCliEntrypoint({ args })
}
else {
  const terminator = featureArgs.indexOf("--")
  const featureOptions = terminator < 0 ? featureArgs : featureArgs.slice(0, terminator)

  const optionalOwners = () => import("./internal/optional-owners.ts")

  const hasChoicesPackage = (): boolean => {
    try {
      import.meta.resolve("@vite-hub/choices/package.json")
      return true
    }
    catch {
      return false
    }
  }

  const runLazySandboxFeature = async (
    name: string,
    commandArgs: string[],
    context: ViteHubCliContext,
  ): Promise<number> => {
    const { createSandboxCliNamespace } = await import("./sandbox-cli.ts")
    const target = createSandboxCliNamespace().features.find(item => item.name === name)
    return target ? (await target.run(commandArgs, context) ?? 0) : 1
  }

  const sandboxStubNamespace: ViteHubCliCommandNamespace = {
    description: "Serve and check an SSH Sandbox runner, and print the status of a Sandbox. Does not load the project config.",
    features: [
      {
        description: "Serve authenticated SSH commands for provider Drivers.",
        name: "serve",
        run: (commandArgs, context) => runLazySandboxFeature("serve", commandArgs, context),
        usage: "vitehub sandbox serve --user <name> --host-key <file> --authorized-key <file> [--host <address>] [--port <port>] [--cwd <dir>] [--drain-timeout <ms>]",
      },
      {
        description: "Check that a provider Driver starts through the SSH runner.",
        name: "check",
        run: (commandArgs, context) => runLazySandboxFeature("check", commandArgs, context),
        usage: "vitehub sandbox check --user <name> --identity-file <file> [--host-key-file <file> | --known-hosts-file <file>] [--host <address>] [--port <port>] [--driver <codex|claude-code>] [--timeout <ms>]",
      },
      {
        description: "Print the id, the driver, and the state of a Sandbox, as useSandbox(id).status() returns them.",
        name: "status",
        run: (commandArgs, context) => runLazySandboxFeature("status", commandArgs, context),
        usage: "vitehub sandbox status <id> [--driver <cloudflare|container|crabbox|trusted-host|vercel>] [--json]",
      },
    ],
    name: "sandbox",
  }

  const runLazyChoicesFeature = async (
    name: string,
    commandArgs: string[],
    context: ViteHubCliContext,
  ): Promise<number> => {
    const { importOptionalOwner, requireOptionalOwner } = await optionalOwners()
    const cli = requireOptionalOwner(await importOptionalOwner("@vite-hub/choices", () => import("@vite-hub/choices/cli")), "choices")
    const target = cli.createChoicesCliNamespace().features.find(item => item.name === name)
    return target ? (await target.run(commandArgs, context) ?? 0) : 1
  }

  const choicesStubNamespace: ViteHubCliCommandNamespace = {
    description: "List the Choices of the app and run one with a text. Does not load the project config.",
    features: [
      {
        description: "List the exports of defineChoices() results, by file.",
        name: "list",
        run: (commandArgs, context) => runLazyChoicesFeature("list", commandArgs, context),
        usage: "vitehub choices list [--json]",
      },
      {
        description: "Run one Choices definition with a text and print the selection as JSON. --inspect prints the questions without a model call.",
        name: "run",
        run: (commandArgs, context) => runLazyChoicesFeature("run", commandArgs, context),
        usage: "vitehub choices run <file> <text> [--export <name>] [--context <json>] [--inspect]",
      },
    ],
    name: "choices",
  }

  const agentRuntimeFeatures: ViteHubCliCommandNamespace = {
    features: [{
      name: "eval",
      run: async (commandArgs, context) => {
        const { importOptionalOwner, requireOptionalOwner } = await optionalOwners()
        return requireOptionalOwner(await importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/cli")), "agent").runAgentEvalWithoutConfig(commandArgs, context)
      },
    }, {
      name: "emulator",
      run: async (commandArgs, context) => {
        const { importOptionalOwner, requireOptionalOwner } = await optionalOwners()
        return requireOptionalOwner(await importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/internal/agent-emulator-cli")), "agent").runAgentEmulatorCli(commandArgs, context)
      },
    }, {
      name: "invocations",
      run: async (commandArgs, context) => {
        const { importOptionalOwner, requireOptionalOwner } = await optionalOwners()
        const cli = requireOptionalOwner(await importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/internal/agent-invocations-cli")), "agent")
        const { readAgentJournalPostgres, readAgentJournalStateUrl } = await import("./internal/runtime-feature-guard.ts")
        const stateUrl = await readAgentJournalStateUrl(context.rootDir, context.env)
        return cli.runAgentInvocationsCli(commandArgs, {
          ...context,
          journalPostgres: async () => await readAgentJournalPostgres(context.rootDir, context.env),
          ...(stateUrl ? { stateUrl } : {}),
        })
      },
    }],
    name: "agent",
  }

  const [connectionsCli, choicesNamespace, sandboxNamespace, kvCli, bundleCli, contentCli, secretCli] = await Promise.all([
    namespace === "connections" ? optionalOwners().then(({ importOptionalOwner }) => importOptionalOwner("@vite-hub/connections", () => import("@vite-hub/connections/cli"))) : undefined,
    namespace === "choices"
      ? optionalOwners().then(({ importOptionalOwner }) => importOptionalOwner("@vite-hub/choices", () => import("@vite-hub/choices/cli"))).then(cli => cli?.createChoicesCliNamespace())
      : hasChoicesPackage() ? choicesStubNamespace : undefined,
    namespace === "sandbox"
      ? import("./sandbox-cli.ts").then(({ createSandboxCliNamespace }) => createSandboxCliNamespace())
      : sandboxStubNamespace,
    namespace === "kv" ? optionalOwners().then(({ importOptionalOwner }) => importOptionalOwner("@vite-hub/kv", () => import("@vite-hub/kv/cli"))) : undefined,
    namespace === "bundle" ? import("@vite-hub/bundle/cli") : undefined,
    namespace === "content" && (feature === "infer" || (feature === "check" && featureOptions.includes("--dir")))
      ? import("@vite-hub/content/cli")
      : undefined,
    namespace === "secret" ? import("@vite-hub/env/cli") : undefined,
  ])

  const contentRuntimeFeatures = contentCli?.createContentCliContributor().namespaces.map(entry => ({
    ...entry,
    features: entry.features.filter(command => command.name === feature),
  })) ?? []

  const secretRuntimeNamespace: ViteHubCliCommandNamespace = {
    description: "Generate and derive app secrets without loading project configuration.",
    features: secretCli?.secretCliFeatures ?? [],
    name: "secret",
  }

  runViteHubCliEntrypoint({
    args,
    helpNamespaces: {
      database: async () => {
        const { importOptionalOwner } = await optionalOwners()
        return (await importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/cli")))?.createDbCliContributor()?.namespaces[0]
      },
    },
    loadConfig: async (root, command, mode) => {
      const { loadViteHubCliConfig } = await import("./internal/cli-config.ts")
      return await loadViteHubCliConfig(root, command, mode, {
        envMetadataOnly: namespace === "env" && feature === "example",
        prepareNuxtTypes: namespace === "email" && feature === "preview",
      })
    },
    runtimeFeatureGuard: async (guardNamespace, guardFeature, cwd) => {
      if (guardNamespace !== "agent" || (guardFeature !== "emulator" && guardFeature !== "eval" && guardFeature !== "invocations")) return true
      const { hasProjectConfig, isAgentCliEnabled, isAgentEmulatorStandalone } = await import("./internal/runtime-feature-guard.ts")
      if (guardFeature === "eval") return !hasProjectConfig(cwd)
      if (guardFeature === "emulator") return isAgentEmulatorStandalone(featureOptions, process.env, cwd)
      return isAgentCliEnabled(cwd)
    },
    runtimeFeatures: [agentRuntimeFeatures, ...connectionsCli?.createConnectionsCliContributor().namespaces ?? [], ...kvCli?.createKVCliContributor().namespaces ?? [], ...contentRuntimeFeatures],
    runtimeNamespaces: [...bundleCli?.bundleCliContributor.namespaces ?? [], ...choicesNamespace ? [choicesNamespace] : [], sandboxNamespace, secretRuntimeNamespace],
  })
}
