import { ownModule } from "@vite-hub/internal/build/paths"
import { consoleOperations } from "@vite-hub/internal/console-operations"
import { setupCommandNames } from "@vite-hub/internal/operation-definition"
import { operationCliPath } from "@vite-hub/internal/operations"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { hubBlob } from "@vite-hub/blob/vite";
import { hubBundle } from "@vite-hub/bundle/vite";
import { hubChannels } from "@vite-hub/channels/vite";
import { hubDaemon } from "@vite-hub/daemon/vite";
import { createAgentCliContributor } from "@vite-hub/agent/cli";
import { hubAnalytics } from "@vite-hub/analytics/vite";
import { runViteHubCli } from "@vite-hub/cli";
import { createCmsCliContributor } from "@vite-hub/cms/vite";
import { createContentCliContributor } from "@vite-hub/content/cli";
import { createChoicesCliNamespace } from "@vite-hub/choices/cli";
import { createDbCliContributor } from "@vite-hub/database/cli";
import { hubEmail } from "@vite-hub/email/vite";
import { hubEnv } from "@vite-hub/env/vite";
import { hubI18n } from "@vite-hub/i18n/vite";
import { hubKV } from "@vite-hub/kv/vite";
import { hubQueue } from "@vite-hub/queue/vite";
import { hubRateLimit } from "@vite-hub/rate-limit/vite";
import { hubWorkflow } from "@vite-hub/workflow/vite";
import { hubSchedule } from "@vite-hub/schedule/vite";
import { hubWorkspace } from "@vite-hub/workspace/vite";
import { describe, expect, it } from "vitest";

import { createSandboxCliNamespace } from "../src/sandbox-cli.ts";
import { viteHubTypesPlugin } from "../src/internal/types.ts";
import { loadConsoleOperations } from "../src/console/operation-modules.ts";
import { taskOperations } from "../src/task/operations.ts";
import { viteHubTaskPlugin } from "../src/task/vite.ts";
import { viteHubCachePlugin } from "../src/cache/vite.ts";
import { viteHubDurabilityPlugin } from "../src/durability/vite.ts";
import { resolveConfig } from "vite";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const cliReference = join(repoRoot, "docs/content/docs/cli/commands.md");
const evalFixtureRoot = join(repoRoot, "packages/agent/test/fixtures");

async function daemonPlugin() {
  const root = mkdtempSync(join(tmpdir(), "vitehub-cli-docs-daemon-"));
  mkdirSync(join(root, "server/daemons"), { recursive: true });
  writeFileSync(join(root, "server/daemons/reader.ts"), "export default { run() {} }\n");
  const plugin = hubDaemon();
  const config = plugin.config;
  if (!config || typeof config !== "object" || !("handler" in config)) throw new TypeError("Expected the Daemon config hook.");
  await Reflect.apply(config.handler, {}, [{ root }, { command: "serve", mode: "development" }]);
  return plugin;
}

async function channelsPlugin() {
  const root = mkdtempSync(join(tmpdir(), "vitehub-cli-docs-channels-"));
  try {
    mkdirSync(join(root, "server/channels"), { recursive: true });
    writeFileSync(join(root, "server/channels/alerts.ts"), "export default { adapter: { kind: 'fixture' } }\n");
    const plugin = hubChannels();
    await resolveConfig({ configFile: false, plugins: [plugin], root }, "serve");
    return plugin;
  }
  finally {
    rmSync(root, { force: true, recursive: true });
  }
}

function stream() {
  let value = "";
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk);
    },
  };
}

function helpNames(output: string, heading: string): string[] {
  const section = output.split(`${heading}\n`, 2)[1]?.split("\n\n", 1)[0];
  if (section === undefined) throw new TypeError(`Missing CLI help heading: ${heading}`);
  return [...new Set([...section.matchAll(/^ {2}(\S+)(?: \S+)*?(?:\s{2,}|$)/gm)].map((match) => match[1]!))];
}

function documentedCommands(): string[] {
  const source = readFileSync(cliReference, "utf8");
  return [...source.matchAll(/^\| `vitehub ([a-z0-9-]+) ([a-z0-9-]+)`\s+\|/gm)]
    .map((match) => `${match[1]} ${match[2]}`)
    .sort();
}

function documentedRootCommands(): string[] {
  const source = readFileSync(cliReference, "utf8");
  return [...source.matchAll(/^\| `vitehub ([a-z0-9-]+)` \| [^|]+ \| ViteHub CLI \|/gm)].map((match) => match[1]!).sort();
}

function documentedNamespaces(): string[] {
  const source = readFileSync(cliReference, "utf8");
  const sample = source.split("Available namespaces:\n", 2)[1]?.split("```", 1)[0];
  if (sample === undefined) throw new TypeError("Missing sample CLI help output.");
  return helpNames(`Available namespaces:\n${sample}`, "Available namespaces:").sort();
}

describe("CLI documentation contract", () => {
  it("indexes every command from the live package contributors", async () => {
    const blobPlugin: unknown = hubBlob();
    const agent = createAgentCliContributor({ rootDir: evalFixtureRoot });
    const database = createDbCliContributor();
    if (!agent || !database) throw new TypeError("Expected the default CLI contributors.");
    const emailPlugin: unknown = hubEmail({ driver: "resend" });
    const schedulePlugin: unknown = hubSchedule();
    const workspacePlugin: unknown = hubWorkspace();
    const workflowPlugin: unknown = hubWorkflow();
    const typesPlugin: unknown = viteHubTypesPlugin();
    const plugins: unknown[] = [
      hubAnalytics(),
      blobPlugin,
      await channelsPlugin(),
      { vitehub: { cli: agent } },
      { vitehub: { cli: database } },
      { vitehub: { cli: createContentCliContributor() } },
      { vitehub: { cli: createCmsCliContributor() } },
      await daemonPlugin(),
      hubEnv(),
      hubI18n({ locales: ["en", "es"] }),
      emailPlugin,
      hubKV(),
      hubQueue(),
      hubRateLimit(),
      schedulePlugin,
      workflowPlugin,
      workspacePlugin,
      viteHubTaskPlugin(),
      viteHubDurabilityPlugin(),
      viteHubCachePlugin(),
      { vitehub: { operations: [{ export: "taskOperations", load: async () => taskOperations, module: ownModule(import.meta.url, "task/operations") }] } },
      { vitehub: { operations: [{ export: "consoleOperations", load: async () => (await loadConsoleOperations()).filter((operation) => operation.name.startsWith("databases.") || operation.name === "invocations.usage"), module: "vite-hub/console/server" }] } },
      typesPlugin,
      hubBundle(),
    ];
    const loadConfig = async () => ({ plugins, root: repoRoot });
    const rootHelp = stream();
    const runtimeNamespaces = [createChoicesCliNamespace(), createSandboxCliNamespace()];

    await expect(
      runViteHubCli({ args: ["--help"], loadConfig, runtimeNamespaces, stdout: rootHelp }),
    ).resolves.toBe(0);
    const namespaces = helpNames(rootHelp.output(), "Available namespaces:");
    const commands: string[] = [];
    const singleCommands: string[] = [];

    for (const namespace of namespaces) {
      const namespaceHelp = stream();
      await expect(
        runViteHubCli({
          args: [namespace, "--help"],
          loadConfig,
          runtimeNamespaces,
          stdout: namespaceHelp,
        }),
      ).resolves.toBe(0);
      if (!namespaceHelp.output().includes("Available features:")) {
        singleCommands.push(namespace);
        continue;
      }
      for (const feature of helpNames(namespaceHelp.output(), "Available features:")) {
        commands.push(`${namespace} ${feature}`);
      }
    }

    const projectCommands = helpNames(rootHelp.output(), "Project:");
    const accountCommands = helpNames(rootHelp.output(), "Console account:");
    const consoleCommands = [...new Set(consoleOperations.filter(operation => operation.exclude?.cli === undefined).map(operation => operationCliPath(operation).namespace))];
    expect(projectCommands).toEqual(["init", "add", "remove", "update", "catalog", "status", "link", "unlink", "deploy", "deployments", "plugin", "drain"]);
    expect(accountCommands).toEqual(["login", "logout", ...consoleCommands]);
    expect(setupCommandNames).toEqual(expect.arrayContaining(["whoami", "apps", "teams", "members", "invitations", "keys", "mcp-connections", "account", "app-env", "access"]));
    expect(documentedRootCommands()).toEqual([...projectCommands, ...accountCommands].sort());
    expect(documentedNamespaces()).toEqual([...namespaces].sort());
    expect(documentedCommands()).toEqual(commands.sort());
    const reference = readFileSync(cliReference, "utf8");
    expect(singleCommands.filter((command) => !reference.includes(`| \`vitehub ${command}\` |`))).toEqual([]);
  });
});
