import { execFile } from "node:child_process"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { afterAll, beforeAll, it } from "vitest"

import { packedWorkspacePackages, syncPackedWorkspaceDependencies } from "../../internal/test-utils/published-types.js"

const execFileAsync = promisify(execFile)
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const workspaceRoot = resolve(packageRoot, "../..")
const fixtureRoot = join(packageRoot, "fixtures", "published-chat-adapter-types")
const tsc = resolve(workspaceRoot, "node_modules/typescript/bin/tsc")
const childProcessTimeout = 20_000
const packedPackages = await packedWorkspacePackages(workspaceRoot, [
  "agent",
  "sandbox",
  "connections",
  "env",
  "forge",
  "gateways",
  "markdown-template",
  "rate-limit",
  "runtime",
  "source",
  "workspace",
])
let consumerRoot: string | undefined

async function runPnpm(args: string[], cwd: string): Promise<void> {
  try {
    const npmExecPath = process.env.npm_execpath
    if (npmExecPath?.includes("pnpm")) {
      await execFileAsync(npmExecPath, args, {
        cwd,
        killSignal: "SIGKILL",
        timeout: childProcessTimeout,
      })
      return
    }
    await execFileAsync("corepack", ["pnpm", ...args], {
      cwd,
      killSignal: "SIGKILL",
      timeout: childProcessTimeout,
    })
  }
  catch (error) {
    const output = error as Error & { stderr?: string, stdout?: string }
    throw new Error([output.message, output.stdout, output.stderr].filter(Boolean).join("\n"), { cause: error })
  }
}

beforeAll(async () => {
  consumerRoot = await mkdtemp(join(tmpdir(), "vitehub-agent-chat-types-"))
  await cp(fixtureRoot, consumerRoot, { recursive: true })
  await syncPackedWorkspaceDependencies(
    consumerRoot,
    workspaceRoot,
    packedPackages.map(name => `@vite-hub/${name}`),
  )
  const packs = await Promise.allSettled(packedPackages.map(name =>
    runPnpm(["pack", "--pack-destination", consumerRoot!], join(workspaceRoot, "packages", name))))
  const failedPack = packs.find(result => result.status === "rejected")
  if (failedPack) throw failedPack.reason
  await runPnpm([
    "install",
    "--prefer-offline",
    "--ignore-scripts",
    "--no-frozen-lockfile",
    "--strict-peer-dependencies",
    "--config.blockExoticSubdeps=false",
  ], consumerRoot)
}, 60_000)

afterAll(async () => {
  if (consumerRoot) await rm(consumerRoot, { force: true, recursive: true })
})

it("accepts Agent's public adapter type in the published chat factories", { timeout: 25_000 }, async () => {
  try {
    await execFileAsync(process.execPath, [tsc, "--noEmit", "-p", consumerRoot!], {
      cwd: packageRoot,
      killSignal: "SIGKILL",
      timeout: childProcessTimeout,
    })
  }
  catch (error) {
    const output = error as Error & { stderr?: string, stdout?: string }
    throw new Error([output.message, output.stdout, output.stderr].filter(Boolean).join("\n"), { cause: error })
  }
})

it("loads the Telegram SDK from packed Channels without an app dependency", { timeout: 25_000 }, async () => {
  await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { telegram } from "@vite-hub/channels/adapters";
    assert.equal(import.meta.resolve("@vite-hub/channels/adapters").includes("node_modules"), true);
    assert.throws(() => import.meta.resolve("@chat-adapter/telegram"), { code: "ERR_MODULE_NOT_FOUND" });
    const adapter = await telegram({ botToken: "test-token", mode: "webhook", webhookSecret: false }).adapter({});
    assert.equal(adapter.name, "telegram");
  `], { cwd: consumerRoot!, timeout: childProcessTimeout, killSignal: "SIGKILL" });
})

it("shares private authority across packed Agent, Connections, and Env", { timeout: 25_000 }, async () => {
  await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { createClient } from "@libsql/client";
    import { drizzle } from "drizzle-orm/libsql";
    import { defineAgent, runAgent } from "@vite-hub/agent";
    import * as identityAPI from "@vite-hub/agent/env-identity";
    import { agentEnvAccess } from "@vite-hub/env/internal/agent";
    import { apiKey, defineConnection } from "@vite-hub/connections";
    import { createConnectionsRuntime, createDatabaseConnectionStore } from "@vite-hub/connections/server";
    assert.deepEqual(Object.keys(identityAPI), ["readAgentEnvIdentity", "readAgentEnvParents"]);
    assert.throws(() => agentEnvAccess({ name: "owner" }), { code: "ENV_BRIDGE_UNTRUSTED" });
    const db = createClient({ url: ":memory:" });
    try {
      const runtime = createConnectionsRuntime({
        definitions: { service: defineConnection({
          provider: apiKey({ origins: ["https://service.example"] }),
          access: { "agent:owner": { read: true } },
        }) },
        store: createDatabaseConnectionStore({ db: drizzle({ client: db }), encryptionKeys: [new Uint8Array(32).fill(3)] }),
        fetch: async (_input, init) => {
          assert.equal(new Headers(init.headers).get("authorization"), "Bearer packed-secret");
          return new Response("ok");
        },
      });
      await runtime.setKey({ actor: "user:owner", name: "service", key: "packed-secret" });
      for (const name of ["owner", "other"]) {
        const agent = defineAgent({ name, runtime: false, driver: { async run(context) {
          const access = agentEnvAccess(context.agentIdentity);
          assert.throws(() => agentEnvAccess({ ...context.agentIdentity }), { code: "ENV_BRIDGE_UNTRUSTED" });
          return await (await runtime.client("service", { access }).fetch("https://service.example/data")).text();
        } } });
        const [error, result] = await runAgent(agent, {});
        if (name === "owner") { assert.equal(error, undefined); assert.equal(result.text, "ok"); }
        else assert.equal(error.cause.code, "CONNECTIONS_DENIED");
      }
    } finally { db.close(); }
  `], { cwd: consumerRoot!, timeout: childProcessTimeout, killSignal: "SIGKILL" });
})
