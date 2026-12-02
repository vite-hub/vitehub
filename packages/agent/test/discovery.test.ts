import { channelDeliveryHandlers } from "../src/internal/channel-delivery-handlers.ts"
import { asUnknownBoundary } from "../src/internal/runtime-type.ts"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"

import { describe, expect, it, vi } from "vitest"

import { createAgentEvalInclude, discoverAgentDefinitions, discoverAgentEvalFiles, discoverOpenChannelAuthority } from "../src/discovery.ts"
import { getMessageText } from "../src/messages.ts"
import { installStubPackages } from "./support/stub-packages.ts"

import type { IncomingMessage, ServerResponse } from "node:http"
import type { Connect } from "vite"
import type { AgentRunInput } from "../src/index.ts"

async function createTempRoot(prefix: string) {
  return await mkdtemp(join(tmpdir(), prefix))
}

it("escapes glob syntax in Agent Eval roots", () => {
  const include = createAgentEvalInclude(["/repo/app[1]/server?(external)"])
  expect(include).toContain("/repo/app\\[1\\]/server\\?\\(external\\)/**/*.eval.?(m)ts")
})

it("discovers executable Agent Eval files without treating fixture directories as evals", async () => {
  const root = await createTempRoot("vitehub-agent-evals-")
  try {
    await mkdir(join(root, "evals"), { recursive: true })
    await mkdir(join(root, "server", "agents", "support"), { recursive: true })
    await writeFile(join(root, "evals", "cases.json"), "[]\n", "utf8")
    await writeFile(join(root, "evals", "reference.xlsx"), "fixture", "utf8")
    await writeFile(join(root, "server", "agents", "support", "EVAL.TS"), "export default defineEval({})", "utf8")

    expect(discoverAgentEvalFiles([root])).toEqual([])

    const suffixEval = join(root, "server", "agents", "support.eval.ts")
    const folderEval = join(root, "server", "agents", "support", "eval.mts")
    const tsxEval = join(root, "server", "agents", "support.eval.tsx")
    await writeFile(suffixEval, "export default defineEval({})", "utf8")
    await writeFile(folderEval, "export default defineEval({})", "utf8")
    await writeFile(tsxEval, "export default defineEval({})", "utf8")

    expect(discoverAgentEvalFiles([root])).toEqual([suffixEval, tsxEval, folderEval])
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})

function responseChunkText(chunk: unknown) {
  if (typeof chunk === "string") return chunk
  if (Buffer.isBuffer(chunk)) return chunk.toString("utf8")
  if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString("utf8")
  return String(chunk)
}

function createFakeServer(root: string, module: unknown) {
  const handlers: Connect.NextHandleFunction[] = []
  const server = {
    config: {
      root,
      server: { port: 3000 },
    },
    middlewares: {
      use: vi.fn((handler: Connect.NextHandleFunction) => {
        handlers.push(handler)
      }),
    },
    resolvedUrls: {
      local: ["http://localhost:3000/"],
    },
    ssrLoadModule: vi.fn(async () => module),
  }
  return { handlers, server }
}

/** Headers with the private Agent Dev Loop token, as `vitehub agent dev` sends them. */
async function devLoopTokenHeaders(root: string): Promise<Record<string, string>> {
  const { readWorkspaceDevToken, workspaceDevTokenHeader, workspaceDevTokenServerId } = await import("@vite-hub/workspace/server")
  const token = await readWorkspaceDevToken(root, { serverId: workspaceDevTokenServerId(3000) })
  if (!token) throw new Error("The Agent Dev Loop endpoint must write its private token.")
  return { [workspaceDevTokenHeader]: token }
}

async function configurePluginServer(plugin: { configureServer?: unknown }, server: unknown) {
  const hook = plugin.configureServer
  if (typeof hook === "function") {
    await hook(server)
  }
  else if (hook && typeof hook === "object" && "handler" in hook && typeof hook.handler === "function") {
    await hook.handler(server)
  }
}

async function invokeMiddleware(
  handlers: readonly Connect.NextHandleFunction[],
  body: Record<string, unknown>,
  url = "/__vitehub/agent/invocation-stream",
  headers: IncomingMessage["headers"] = { "content-type": "text/plain" },
  method = "POST",
  options: { onResponse?: (res: ServerResponse) => void } = {},
) {
  let output = ""
  // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
  const req = Readable.from([JSON.stringify(body)]) as IncomingMessage
  req.headers = headers
  req.method = method
  req.url = url

  const result = await new Promise<{ body: string, statusCode: number }>((resolve, reject) => {
    let statusCode = 200
    const closeListeners = new Set<(...args: unknown[]) => void>()
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    const res = asUnknownBoundary({
      destroy(error?: Error) {
        reject(error || new Error("response destroyed"))
      },
      end(chunk?: unknown) {
        if (chunk) output += responseChunkText(chunk)
        resolve({ body: output, statusCode })
      },
      get statusCode() {
        return statusCode
      },
      emit(event: string, ...args: unknown[]) {
        if (event !== "close") return false
        const listeners = [...closeListeners]
        closeListeners.clear()
        for (const listener of listeners) listener(...args)
        return listeners.length > 0
      },
      off(event: string, listener: (...args: unknown[]) => void) {
        if (event === "close") closeListeners.delete(listener)
        return res
      },
      once(event: string, listener: (...args: unknown[]) => void) {
        if (event === "close") closeListeners.add(listener)
        return res
      },
      set statusCode(value: number) {
        statusCode = value
      },
      setHeader: vi.fn(),
      write(chunk: unknown) {
        output += responseChunkText(chunk)
        return true
      },
    }) as ServerResponse

    options.onResponse?.(res)
    let nextHandler = 0
    const next = (error?: unknown) => {
      if (error) return reject(error)
      const handler = handlers[nextHandler++]
      if (!handler) return reject(new Error("middleware passed through"))
      handler(req, res, next)
    }
    next()
  })

  return result
}

describe("open Channel authority", () => {
  const agent = (options: string) => `import { defineAgent } from "@vite-hub/agent"\nexport default defineAgent({ ${options} })\n`

  it("warns for literal write Capabilities on a chat Channel", () => {
    expect(discoverOpenChannelAuthority(agent(`channels: { slack: defineChannel({ adapter: slack(), capabilities: [kv({ mode: "write" }), db({ mode: "write" }), blob({ mode: "write" }), skills({ shellExecution: "write" }), defineCapability({ id: "writer", mode: "write" })] }) }`), "agent.ts"))
      .toEqual(["blob", "db", "defineCapability", "kv", "skills"])
  })

  it("does not assume unknown named Channels, triggers, or disabled webhooks admit authors", () => {
    for (const options of [
      `channels: ["portal", "github"], capabilities: [email()]`,
      `channels: { gitlab: gitlab(), forgejo: forgejo() }, capabilities: [email()]`,
      `capabilities: [chat({ platforms: { slack: () => ({}) }, webhooks: { slack: false } }), email()]`,
    ]) expect(discoverOpenChannelAuthority(agent(options), "agent.ts")).toEqual([])
  })

  it("reports a distinct build warning for each affected Agent with named Channels", async () => {
    const root = await createTempRoot("vitehub-channel-authority-")
    try {
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await mkdir(join(root, "server", "channels"))
      for (const name of ["one", "two"]) {
        await writeFile(join(root, "server", "agents", `${name}.ts`), agent(`channels: ["${name}"], capabilities: [email()]`))
        await writeFile(join(root, "server", "channels", `${name}.ts`), `export default defineChannel({ adapter: slack() })`)
      }
      await writeFile(join(root, "server", "agents", "portal.ts"), agent(`channels: ["portal"], capabilities: [email()]`))
      await writeFile(join(root, "server", "channels", "portal.ts"), `export default defineChannel({ adapter: webChat() })`)
      const { resolveConfig } = await import("vite")
      const { hubAgent } = await import("../src/vite.ts")
      await resolveConfig({ configFile: false, logLevel: "silent", plugins: [hubAgent()], root }, "build")
      const { hints } = JSON.parse(await readFile(join(root, ".vitehub", "hints.json"), "utf8"))
      expect(hints).toEqual(expect.arrayContaining(["one", "two"].map(name => expect.objectContaining({
        code: "AGENT_CHANNELS_REFUSE_ALL_AUTHORS",
        sources: [`server/agents/${name}.ts:1:1`],
        why: expect.stringContaining(`Agent ${name}`),
      }))))
      expect(hints).not.toContainEqual(expect.objectContaining({ sources: ["server/agents/portal.ts:1:1"] }))
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("names the Capabilities that act with the owner's authority when adapter Channels have no access({ chat })", () => {
    expect(discoverOpenChannelAuthority(agent(`channels: { slack: slack() }, capabilities: [gmail(), workspaceShell({ mode: "write" }), mcp({ servers: { github: { connection: "github" } } }), fetch()]`), "agent.ts"))
      .toEqual(["gmail", "mcp", "workspaceShell"])
    expect(discoverOpenChannelAuthority(agent(`capabilities: [chat({ webhooks: { slack: {} } }), email()]`), "agent.ts")).toEqual(["email"])
  })

  it("stays quiet with access({ chat }), without adapter Channels, or without authority", () => {
    expect(discoverOpenChannelAuthority(agent(`channels: { slack: slack() }, capabilities: [access({ chat: { resolve: () => true } }), gmail()]`), "agent.ts")).toEqual([])
    expect(discoverOpenChannelAuthority(agent(`capabilities: [chat(), gmail()]`), "agent.ts")).toEqual([])
    expect(discoverOpenChannelAuthority(agent(`channels: { web: webChat(), inbox: gmail() }, capabilities: [email()]`), "agent.ts")).toEqual([])
    expect(discoverOpenChannelAuthority(agent(`channels: { web: webChat(), slack: slack() }, capabilities: [email()]`), "agent.ts")).toEqual(["email"])
    expect(discoverOpenChannelAuthority(agent(`channels: { slack: slack() }, capabilities: [workspaceShell(), forge(), mcp({ servers: { docs: { url: "https://example.com" } } })]`), "agent.ts")).toEqual([])
  })

  it("still names authority when access() only scopes a Workspace", () => {
    expect(discoverOpenChannelAuthority(agent(`channels: { slack: slack() }, capabilities: [access({ workspace: { scope: () => "a" } }), forge({ mode: "write" })]`), "agent.ts")).toEqual(["forge"])
  })
})

describe("agent discovery", () => {
  it("discovers Vite suffix agents without scanning server files", async () => {
    const root = await createTempRoot("vitehub-agent-vite-")
    await mkdir(join(root, "src"), { recursive: true })
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "src", "triager.agent.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "ignored.agent.ts"), "export default {}", "utf8")

    expect(discoverAgentDefinitions({ rootDir: root })).toEqual([
      expect.objectContaining({
        name: "triager",
        source: "vite-suffix",
      }),
    ])
  })

  it("normalizes file-derived Agent identities", async () => {
    const root = await createTempRoot("vitehub-agent-normalized-name-")
    await writeFile(join(root, "review .agent.ts"), "export default {}", "utf8")

    expect(discoverAgentDefinitions({ rootDir: root })).toEqual([
      expect.objectContaining({ name: "review", source: "vite-suffix" }),
    ])
  })

  it("rejects file-derived Agent identities beyond the persisted identity limit", async () => {
    const root = await createTempRoot("vitehub-agent-long-name-")
    const segments = Array.from({ length: 6 }, (_, index) => `${index}-${"a".repeat(90)}`)
    const directory = join(root, "server", "agents", ...segments)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "index.ts"), "export default {}", "utf8")

    expect(() => discoverAgentDefinitions({ mode: "server-agents", scanDirs: [join(root, "server")] }))
      .toThrow("[vitehub] Agent names cannot exceed 512 characters.")
  })

  it("discovers server agent files and colocated workspace configs", async () => {
    const root = await createTempRoot("vitehub-agent-server-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await mkdir(join(root, "server", "agents", "docs"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "agents", "docs", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "docs", source: "server-agent-workspace", workspace: "docs" }),
      expect.objectContaining({ name: "support", source: "server-agents" }),
    ])
  })

  it("reads local Sources of a flat application Agent from the project root", async () => {
    const root = await createTempRoot("vitehub-agent-flat-source-root-")
    const layer = await createTempRoot("vitehub-agent-flat-source-root-layer-")
    const serverDir = join(root, "src", "backend")
    await mkdir(join(serverDir, "agents", "support"), { recursive: true })
    await mkdir(join(layer, "server", "agents"), { recursive: true })
    await writeFile(join(serverDir, "agents", "assistant.ts"), "export default defineAgent({ driver: { model } })", "utf8")
    await writeFile(join(serverDir, "agents", "support", "agent.ts"), "export default defineAgent({ driver: { model } })", "utf8")
    await writeFile(join(layer, "server", "agents", "triage.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    const options = {
      mode: "server-agents" as const,
      rootDir: root,
      scanDirs: [serverDir, join(layer, "server")],
    }
    const definitions = discoverAgentDefinitions(options)

    expect(definitions.find(definition => definition.name === "assistant")).toMatchObject({ sourceRootDir: root })
    expect(definitions.find(definition => definition.name === "support")).not.toHaveProperty("sourceRootDir")
    expect(definitions.find(definition => definition.name === "triage")).not.toHaveProperty("sourceRootDir")
  })

  it("does not discover folder Agents from nested Git worktrees", async () => {
    const root = await createTempRoot("vitehub-agent-nested-worktree-")
    await mkdir(join(root, "server", "agents", "support"), { recursive: true })
    await mkdir(join(root, "server", "agents", "unrelated-worktree"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support", "agent.ts"), "export default defineAgent({ driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "unrelated-worktree", ".git"), "gitdir: /tmp/unrelated.git\n", "utf8")
    await writeFile(join(root, "server", "agents", "unrelated-worktree", "agent.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "support", source: "server-agents" }),
    ])
  })

  it("discovers a flat Agent named agent", async () => {
    const root = await createTempRoot("vitehub-agent-flat-agent-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "agent.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "agent", source: "server-agents" }),
    ])
  })

  it("discovers config files as flat Agents", async () => {
    const root = await createTempRoot("vitehub-agent-config-")
    await mkdir(join(root, "server", "agents", "support"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support", "config.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "support/config", source: "server-agents" }),
    ])
  })

  it("does not discover TypeScript files inside Agent Skill trees", async () => {
    const root = await createTempRoot("vitehub-agent-server-skills-")
    await mkdir(join(root, "server", "agents", "review", "skills", "helper", "scripts"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review", "agent.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "agents", "review", "skills", "helper", "agent.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "agents", "review", "skills", "helper", "scripts", "run.ts"), "export {}", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "review", source: "server-agents" }),
    ])
  })

  it("allows a top-level folder Agent named skills", async () => {
    const root = await createTempRoot("vitehub-agent-server-skills-name-")
    await mkdir(join(root, "server", "agents", "skills"), { recursive: true })
    await writeFile(join(root, "server", "agents", "skills", "agent.ts"), "export default {}", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "skills", source: "server-agents" }),
    ])
  })

  it("discovers an Agent in a folder named home", async () => {
    const root = await createTempRoot("vitehub-agent-server-home-")
    await mkdir(join(root, "server", "agents", "review", "home", "tools"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review", "agent.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "agents", "review", "home", "agent.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "agents", "review", "home", "tools", "index.ts"), "export default {}", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "review", source: "server-agents" }),
      expect.objectContaining({ name: "review/home", source: "server-agents" }),
    ])
  })

  it("ignores eval definitions during server agent discovery", async () => {
    const root = await createTempRoot("vitehub-agent-server-eval-")
    await mkdir(join(root, "server", "agents", "support"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "support", "agent.eval.ts"), "export default defineEval({})", "utf8")
    await writeFile(join(root, "server", "agents", "support", "eval.ts"), "export default defineEval({})", "utf8")
    await writeFile(join(root, "server", "agents", "support.eval.ts"), "export default defineEval({})", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "support", source: "server-agent-workspace", workspace: "support" }),
    ])
  })

  it("ignores helper files inside folder Agents", async () => {
    const root = await createTempRoot("vitehub-agent-server-helpers-")
    await mkdir(join(root, "server", "agents", "chat", "workspace"), { recursive: true })
    await mkdir(join(root, "server", "agents", "review"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "chat", "access.ts"), "export const access = {}", "utf8")
    await writeFile(join(root, "server", "agents", "chat", "audience.test.ts"), "export const test = {}", "utf8")
    await writeFile(join(root, "server", "agents", "chat", "prompts.ts"), "export default { system: 'help' }", "utf8")
    await writeFile(join(root, "server", "agents", "chat", "workspace", "config.ts"), "export const sources = {}", "utf8")
    await writeFile(join(root, "server", "agents", "review", "agent.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "chat", source: "server-agent-workspace", workspace: "chat" }),
      expect.objectContaining({ name: "review", source: "server-agents" }),
    ])
  })

  it("uses folder identity for colocated workspace agents", async () => {
    const root = await createTempRoot("vitehub-agent-workspace-name-")
    await mkdir(join(root, "server", "agents", "docs"), { recursive: true })
    await writeFile(join(root, "server", "agents", "docs", "agent.ts"), "export default defineAgent({ workspace: {}, name: 'context', driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "docs", source: "server-agent-workspace", workspace: "docs" }),
    ])
  })

  it("discovers nested agents named workspace when no parent agent owns the source root", async () => {
    const root = await createTempRoot("vitehub-agent-nested-workspace-")
    await mkdir(join(root, "server", "agents", "team", "workspace"), { recursive: true })
    await writeFile(join(root, "server", "agents", "team", "workspace", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "team/workspace", source: "server-agent-workspace", workspace: "team/workspace" }),
    ])
  })

  it("discovers nested agents named workspace below plain folder Agents", async () => {
    const root = await createTempRoot("vitehub-agent-plain-parent-workspace-")
    await mkdir(join(root, "server", "agents", "team", "workspace"), { recursive: true })
    await writeFile(join(root, "server", "agents", "team", "agent.ts"), "export default defineAgent({ driver: { run: () => 'ok' } })", "utf8")
    await writeFile(join(root, "server", "agents", "team", "workspace", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "team", source: "server-agents", workspace: undefined }),
      expect.objectContaining({ name: "team/workspace", source: "server-agent-workspace", workspace: "team/workspace" }),
    ])
  })

  it("discovers nested file Agents below folder Agents", async () => {
    const root = await createTempRoot("vitehub-agent-nested-file-agent-")
    await mkdir(join(root, "server", "agents", "team"), { recursive: true })
    await writeFile(join(root, "server", "agents", "team", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "team", "access.ts"), "export const access = {}", "utf8")
    await writeFile(join(root, "server", "agents", "team", "review.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    const definitions = discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })

    expect(definitions).toHaveLength(2)
    expect(definitions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "team", source: "server-agent-workspace", workspace: "team" }),
      expect.objectContaining({ name: "team/review", source: "server-agents" }),
    ]))
  })

  it("discovers nested re-exported file Agents below folder Agents", async () => {
    const root = await createTempRoot("vitehub-agent-nested-reexport-agent-")
    await mkdir(join(root, "server", "agents", "team"), { recursive: true })
    await writeFile(join(root, "server", "agents", "team", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "team", "prompts.ts"), "export default { system: 'help' }", "utf8")
    await writeFile(join(root, "server", "agents", "team", "review.ts"), "export { default } from './review-agent'", "utf8")

    const definitions = discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })

    expect(definitions).toHaveLength(2)
    expect(definitions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "team", source: "server-agent-workspace", workspace: "team" }),
      expect.objectContaining({ name: "team/review", source: "server-agents" }),
    ]))
  })

  it("throws on duplicate server agent names", async () => {
    const root = await createTempRoot("vitehub-agent-duplicate-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "agents", "support.js"), "export default {}", "utf8")

    expect(() => discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toThrow("Duplicate agent name")
  })

  it("throws when a folder Agent also has an index definition", async () => {
    const root = await createTempRoot("vitehub-agent-folder-index-duplicate-")
    await mkdir(join(root, "server", "agents", "support"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "support", "index.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    expect(() => discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toThrow("Duplicate agent name")
  })

  it("keeps skill scripts out of index-based Agent discovery", async () => {
    const root = await createTempRoot("vitehub-agent-index-skills-")
    await mkdir(join(root, "server", "agents", "review", "skills", "helper", "scripts"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review", "index.ts"), "export default defineAgent({ driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "review", "skills", "helper", "scripts", "run.ts"), "export default {}", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "review", source: "server-agents" }),
    ])
  })

  it("keeps helper indexes out of folder Agent discovery", async () => {
    const root = await createTempRoot("vitehub-agent-helper-index-")
    await mkdir(join(root, "server", "agents", "support", "lib"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support", "agent.ts"), "export default defineAgent({ driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "support", "lib", "index.ts"), "export * from './helper'", "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "support", source: "server-agents" }),
    ])
  })

  it("throws when a nested folder Agent also has an index definition", async () => {
    const root = await createTempRoot("vitehub-agent-nested-folder-index-duplicate-")
    await mkdir(join(root, "server", "agents", "team", "review"), { recursive: true })
    await writeFile(join(root, "server", "agents", "team", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "team", "review", "agent.ts"), "export default defineAgent({ workspace: {}, driver: { model } })", "utf8")
    await writeFile(join(root, "server", "agents", "team", "review", "index.ts"), "export default defineAgent({ driver: { model } })", "utf8")

    expect(() => discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toThrow("Duplicate agent name")
  })
})

describe("agent chat capability discovery", () => {
  it("discovers chat-capable agents through normal Agent discovery", async () => {
    const root = await createTempRoot("vitehub-agent-chat-identity-")
    await mkdir(join(root, "server", "agents", "docs"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), [
      "import { defineAgent } from '@vite-hub/agent'",
      "import { chat } from '@vite-hub/agent/capabilities'",
      "export default defineAgent({",
      "  name: 'renamed-support',",
      "  capabilities: [chat({ concurrency: 'queue', events: ['directMessage'] })],",
      "})",
    ].join("\n"), "utf8")
    await writeFile(join(root, "server", "agents", "docs", "agent.ts"), [
      "import { defineAgent } from '@vite-hub/agent'",
      "import { chat } from '@vite-hub/agent/capabilities'",
      "export default defineAgent({",
      "  name: 'renamed-docs',",
      "  workspace: {},",
      "  capabilities: [chat({ concurrency: 'queue', events: ['directMessage'] })],",
      "})",
    ].join("\n"), "utf8")
    await writeFile(join(root, "server", "agent.ts"), [
      "import { defineAgent } from '@vite-hub/agent'",
      "import { chat } from '@vite-hub/agent/capabilities'",
      "export const legacy = defineAgent({ capabilities: [chat({ concurrency: 'queue', events: ['directMessage'] })] })",
    ].join("\n"), "utf8")

    expect(discoverAgentDefinitions({
      mode: "server-agents",
      scanDirs: [join(root, "server")],
    })).toEqual([
      expect.objectContaining({ name: "docs", source: "server-agent-workspace", workspace: "docs" }),
      expect.objectContaining({ name: "support", source: "server-agents" }),
    ])
  })

  it("serves Agent Invocation Stream events from the Vite endpoint", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { chat } = await import("../src/capabilities.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    let abortSignal: AbortSignal | undefined
    const agent = defineAgent({
      capabilities: [chat()],
      driver: { run: ({ input }: { input: { abortSignal?: AbortSignal } }) => {
          abortSignal = input.abortSignal
          return "hello from stream"
        } },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      messages: [{
        id: "user-1",
        parts: [{ text: "hello", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "support", trigger: "chat.message", type: "start" }),
      { text: "hello from stream", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
    expect(abortSignal).toBeInstanceOf(AbortSignal)
  }, 15_000)

  it("rejects inherited Agent Trigger names", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-trigger-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "plain.ts"), "export default {}", "utf8")

    const agentRuntime = await import("../src/index.ts")
    const { defineAgent } = agentRuntime
    const resolveTriggerInvocation = vi.spyOn(agentRuntime, "resolveAgentTriggerInvocation")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({ driver: { run: () => "unused" } })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    try {
      const response = await invokeMiddleware(handlers, {
        trigger: "toString",
        messages: [{ id: "user-1", parts: [{ text: "hello", type: "text" }], role: "user" }],
      }, agentInvocationStreamRoute, {
        "content-type": "application/json",
        [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
        ...await devLoopTokenHeaders(root),
      })
      const events = response.body.trim().split("\n").map(line => JSON.parse(line))

      expect(events).toEqual([
        { code: "INTERNAL", error: "Agent Invocation Stream failed.", type: "error" },
        { type: "done" },
      ])
      expect(resolveTriggerInvocation).not.toHaveBeenCalled()
    }
    finally {
      resolveTriggerInvocation.mockRestore()
    }
  })

  it("passes prior chat history to second-turn Agent Dev Loop invocations", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-history-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { chat } = await import("../src/capabilities.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      capabilities: [chat({ triggerHistory: { maxMessages: 3, source: "thread" } })],
      driver: {
        run: ({ messages }) => messages.map(message => `${message.role}:${getMessageText(message)}`).join(" | "),
      },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      messages: [
        {
          id: "user-1",
          parts: [{ text: "remember blue", type: "text" }],
          role: "user",
        },
        {
          id: "assistant-1",
          parts: [{ text: "blue is remembered", type: "text" }],
          role: "assistant",
        },
        {
          id: "user-2",
          parts: [{ text: "what did I ask you to remember?", type: "text" }],
          role: "user",
        },
      ],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "support", trigger: "chat.message", type: "start" }),
      { text: "user:remember blue | assistant:blue is remembered | user:what did I ask you to remember?", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
  }, 10_000)

  it("runs invocation-resolved Capability CLI commands through the Vite endpoint", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: ({ run }) => run?.origin === "dev"
            ? {
                commands: {
                  items: {
                    commands: {
                      list: {
                        description: "List inventory items.",
                        output: { format: "json" },
                        run: ({ json }) => ({ items: [{ id: "item_1" }], json }),
                      },
                    },
                    description: "Inventory item data.",
                  },
                },
                name: "inventory",
              }
            : undefined,
          id: "inventory-runtime",
        }),
      ],
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["items", "list", "--json"],
        name: "inventory",
      },
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({
      argv: ["items", "list", "--json"],
      capability: "inventory-runtime",
      cli: "inventory",
      command: "inventory items list --json",
      exitCode: 0,
      json: {
        items: [{ id: "item_1" }],
        json: true,
      },
    })
  })

  it("propagates client aborts to Capability CLI runs", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-abort-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    let closeResponse: (() => void) | undefined
    let commandSignal: AbortSignal | undefined
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              wait: {
                run: async ({ context }) => {
                  commandSignal = context.input.get().abortSignal
                  if (!commandSignal) throw new Error("Missing Capability CLI abort signal.")
                  const aborted = new Promise<void>((resolve) => {
                    if (commandSignal?.aborted) resolve()
                    else commandSignal?.addEventListener("abort", () => resolve(), { once: true })
                  })
                  closeResponse?.()
                  await aborted
                  return "aborted"
                },
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
        }),
      ],
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["wait"],
        name: "inventory",
      },
      timeout: 90_000,
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    }, "POST", {
      onResponse(res) {
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
        closeResponse = () => (res as ServerResponse & { emit: (event: string) => boolean }).emit("close")
      },
    })

    expect(response.statusCode).toBe(200)
    expect(commandSignal).toBeInstanceOf(AbortSignal)
    expect(commandSignal?.aborted).toBe(true)
  })

  it("preserves model driver context for Capability CLI dev runs", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-model-cli-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ customers: ["acme"] }), {
      headers: { "content-type": "application/json" },
      status: 200,
    }))

    try {
      const { openapi } = await import("../src/capabilities.ts")
      const { defineAgent } = await import("../src/index.ts")
      const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
      const agent = defineAgent({
        capabilities: [
          openapi({
            cli: { name: "portal" },
            operations: ["listCustomers"],
            spec: {
              paths: {
                "/customers": {
                  get: {
                    operationId: "listCustomers",
                    summary: "List customers.",
                  },
                },
              },
              servers: [{ url: "https://portal.example.com/runtime" }],
            },
          }),
        ],
        // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
        driver: { model: {} as never },
      })
      const { handlers, server } = createFakeServer(root, { default: agent })
      const plugin = (await import("../src/vite.ts")).hubAgent()

      await configurePluginServer(plugin, server)

      const response = await invokeMiddleware(handlers, {
        agent: "chat",
        cli: {
          argv: ["list-customers", "--json"],
          name: "portal",
        },
      }, agentInvocationStreamRoute, {
        "content-type": "application/json",
        [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
        ...await devLoopTokenHeaders(root),
      })

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body)).toMatchObject({
        cli: "portal",
        command: "portal list-customers --json",
        exitCode: 0,
        json: { customers: ["acme"] },
      })
      expect(request.mock.calls[0]?.[0]).toBe("https://portal.example.com/runtime/customers")
    }
    finally {
      request.mockRestore()
    }
  })

  it("previews Channel Delivery Effects for Capability CLI dev runs", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-effects-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { channelAdapter } = await import("../src/channels.ts")
    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const reactionEffect = vi.fn()
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              list: {
                output: { format: "json" },
                run: () => [{ id: "item_1" }],
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
          prepare(context) {
            context.delivery.effect({ kind: "reaction", payload: "queued" })
          },
        }),
      ],
      channels: {
        github: channelAdapter("github", {
          [channelDeliveryHandlers]: { reaction: reactionEffect },
          messages: false,
        }),
      },
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["list", "--json"],
        name: "inventory",
      },
      run: { channelId: "github", origin: "dev", runId: "dev-run" },
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).toBe(200)
    const result = JSON.parse(response.body)
    expect(result).toMatchObject({
      cli: "inventory",
      exitCode: 0,
      json: [{ id: "item_1" }],
    })
    expect(result.stderr).toContain("[delivery preview] would reaction on github")
    expect(result.stderr).toContain("\"payload\": \"queued\"")
    expect(reactionEffect).not.toHaveBeenCalled()
  })

  it("passes invoker profile selection into Capability CLI dev runs", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-invoker-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              whoami: {
                output: { format: "json" },
                run: ({ context }) => ({ invoker: context.invoker.id }),
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
        }),
      ],
      invoker: {
        profiles: [
          { id: "support-customer", kind: "customer", label: "Customer" },
          { id: "support-technical", kind: "technical", label: "Technical" },
        ],
      },
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["whoami", "--json"],
        name: "inventory",
      },
      invokerProfileId: "support-technical",
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({
      json: { invoker: "support-technical" },
    })
  })

  it("bypasses output renderers for Capability CLI endpoint envelopes", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-renderer-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const renderOutput = vi.fn(() => ({ wrapped: true }))
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              list: {
                output: { format: "json" },
                run: () => [{ id: "item_1" }],
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
          output(context) {
            context.output.render(renderOutput)
          },
        }),
      ],
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["list", "--json"],
        name: "inventory",
      },
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({
      argv: ["list", "--json"],
      capability: "inventory-runtime",
      cli: "inventory",
      exitCode: 0,
      json: [{ id: "item_1" }],
      stdout: "[\n  {\n    \"id\": \"item_1\"\n  }\n]\n",
    })
    expect(renderOutput).not.toHaveBeenCalled()
  })

  it("bypasses tool transforms for Capability CLI endpoint dispatch", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-transform-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              list: {
                output: { format: "json" },
                run: () => [{ id: "item_1" }],
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
          prepare(context) {
            context.tools.transform(() => undefined)
          },
        }),
      ],
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["list", "--json"],
        name: "inventory",
      },
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({
      capability: "inventory-runtime",
      cli: "inventory",
      exitCode: 0,
      json: [{ id: "item_1" }],
    })
  })

  it("preserves handled Responses from Capability CLI invocations", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-response-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              list: {
                run: () => {
                  throw new Error("CLI command should not run")
                },
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
          input: () => Response.json({ reason: "blocked" }, { status: 409 }),
        }),
      ],
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["list"],
        name: "inventory",
      },
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toEqual({ reason: "blocked" })
  })

  it("enforces Capability CLI invocation timeouts", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-timeout-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              slow: {
                // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
                run: () => new Promise(() => {}) as never,
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
        }),
      ],
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["slow"],
        name: "inventory",
      },
      timeout: 1,
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).toBe(504)
    expect(response.body).toBe("Agent Invocation Stream timed out after 1ms.")
  })

  it("keeps a nested TimeoutError from a Capability CLI command as its own failure", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-cli-nested-timeout-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "chat.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          cli: {
            commands: {
              nested: {
                run: () => {
                  throw new DOMException("MCP call timed out.", "TimeoutError")
                },
              },
            },
            name: "inventory",
          },
          id: "inventory-runtime",
        }),
      ],
      driver: { run: () => "chat fallback" },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "chat",
      cli: {
        argv: ["nested"],
        name: "inventory",
      },
      timeout: 60_000,
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.statusCode).not.toBe(504)
    expect(response.body).not.toContain("Agent Invocation Stream timed out")
  })

  it("normalizes Agent Invocation Stream usage before serializing endpoint events", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-usage-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const usage = { inputTokens: 2, outputTokens: 3, totalTokens: 5 }
    const agent = defineAgent({
      driver: {
        async * run() {
          yield { text: "hello from stream", type: "text-delta" }
          yield { finishReason: "stop", totalUsage: usage, type: "finish" }
        }
      },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      messages: [{
        id: "user-1",
        parts: [{ text: "hello", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "support", type: "start" }),
      { text: "hello from stream", type: "text-delta" },
      { type: "usage", usageRecord: { usage } },
      { reason: "stop", type: "finish" },
      { type: "done" },
    ])
  })

  it("passes Agent Dev Loop payload into message-shaped channel invocations", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-payload-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { webChat } = await import("../src/channels.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const headers = {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
    }
    const agent = defineAgent({
      channels: {
        portal: webChat(),
      },
      driver: { run: ({ context, invoker, messages }) => `payload ${context.get("chat")?.meta?.audience} ${invoker.id} ${getMessageText(messages[0]!)}` },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const discovery = await invokeMiddleware(handlers, {}, agentInvocationStreamRoute, {
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    }, "GET")
    expect(JSON.parse(discovery.body)).toMatchObject({
      agents: [{
        name: "support",
        triggers: ["chat.message"],
      }],
    })

    const response = await invokeMiddleware(handlers, {
      agent: "support",
      payload: {
        meta: { audience: "technical" },
        user: { id: "github:onmax" },
      },
      messages: [{
        id: "user-1",
        parts: [{ text: "/summary", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, { ...headers, ...await devLoopTokenHeaders(root) })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "support", trigger: "chat.message", type: "start" }),
      { text: "payload technical dev:github:onmax /summary", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
  })

  it("does not require Telegram webhook secrets for Agent Dev Loop chat invocations", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-telegram-dev-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "nuxt.ts"), "export default {}", "utf8")

    const { telegram } = await import("../src/channels.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      channels: {
        telegram: telegram({
          // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
          adapter: () => ({}) as never,
          webhooks: { secret: () => "secret-token" },
        }),
      },
      driver: { run: ({ messages }) => `nuxt ${getMessageText(messages[0]!)}` },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "nuxt",
      messages: [{
        id: "user-1",
        parts: [{ text: "difference between useFetch and lazy use fetch?", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "nuxt", trigger: "chat.message", type: "start" }),
      { text: "nuxt difference between useFetch and lazy use fetch?", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
  })

  it("passes Agent Dev Loop payload and prompt into explicit channel trigger invocations", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-channel-payload-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review.ts"), "export default {}", "utf8")

    const { channelAdapter } = await import("../src/channels.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const triggerInputs: unknown[] = []
    const agent = defineAgent({
      channels: {
        github: channelAdapter("github", {
          messages: false,
          triggers: {
            webhook: {
              invoke: (_context, input) => {
                triggerInputs.push(input)
                return {
                  input: {
                    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
                    context: { "review.context": (input as { "review.context"?: unknown })["review.context"] } as AgentRunInput["context"],
                    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
                    prompt: (input as { prompt?: string }).prompt,
                  },
                  run: { channelId: "github", origin: "github-pull-request-comment", runId: "github-run" },
                }
              },
            },
          },
          webhooks: { secretHeader: "x-test-secret", secret: () => "secret-token" },
        }),
      },
      driver: { run: ({ context, input }) => `context ${context.get("review.context")?.number} ${input.prompt}` },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "review",
      payload: {
        "review.context": { number: 42 },
      },
      messages: [{
        id: "user-1",
        parts: [{ text: "/review", type: "text" }],
        role: "user",
      }],
      trigger: "github.webhook",
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(triggerInputs).toEqual([expect.objectContaining({
      "review.context": { number: 42 },
      prompt: "/review",
    })])
    expect(events).toEqual([
      expect.objectContaining({ agent: "review", trigger: "github.webhook", type: "start" }),
      { text: "context 42 /review", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
  })

  it("treats inherited Standard Schema markers as plain Dev Loop trigger inputs", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-inherited-schema-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review.ts"), "export default {}", "utf8")

    const { channelAdapter, defineChannelTrigger } = await import("../src/channels.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const triggerInputs: unknown[] = []
    const inheritedInput = Object.create({ "~standard": { vendor: "forged" } })
    const agent = defineAgent({
      channels: {
        review: channelAdapter("review", {
          messages: false,
          triggers: {
            requested: defineChannelTrigger({
              // SAFETY: This fixture models an untrusted schema-like object with an inherited marker.
              input: inheritedInput as never,
              invoke: (_context, input) => {
                triggerInputs.push(input)
                return { input: { prompt: (input as { prompt?: string }).prompt } }
              },
            }),
          },
        }),
      },
      driver: { run: ({ input }) => input.prompt },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "review",
      payload: { value: "raw" },
      text: "review this",
      trigger: "review.requested",
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(triggerInputs).toHaveLength(1)
    expect(triggerInputs[0]).toMatchObject({ value: "raw", prompt: "review this", run: expect.any(Object) })
    expect(triggerInputs[0]).toHaveProperty("abortSignal", expect.any(AbortSignal))
    expect(response.body).toContain("review this")
  })

  it("recognizes Standard Schema class getters in Dev Loop triggers", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-class-schema-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review.ts"), "export default {}", "utf8")

    const { channelAdapter, defineChannelTrigger } = await import("../src/channels.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    class ClassSchema {
      get ["~standard"]() {
        return {
          vendor: "test",
          version: 1 as const,
          validate(value: unknown) {
            return { value: { prompt: String((value as { prompt?: unknown }).prompt || "").trim() } }
          },
        }
      }
    }
    const triggerInputs: unknown[] = []
    const agent = defineAgent({
      channels: {
        review: channelAdapter("review", {
          messages: false,
          triggers: {
            requested: defineChannelTrigger({
              input: new ClassSchema() as never,
              invoke: (_context, input) => {
                triggerInputs.push(input)
                return { input: { prompt: (input as { prompt: string }).prompt } }
              },
            }),
          },
        }),
      },
      driver: { run: ({ input }) => input.prompt },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()
    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "review",
      payload: { prompt: "  review this  " },
      trigger: "review.requested",
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(triggerInputs).toEqual([{ prompt: "review this" }])
    expect(response.body).toContain("review this")
  })

  it("validates strict typed Dev Loop payloads without runtime metadata", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-typed-payload-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review.ts"), "export default {}", "utf8")

    const v = await import("valibot")
    const { channelAdapter, defineChannelTrigger } = await import("../src/channels.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const invoke = vi.fn((_context: unknown, input: { text: string, prompt: string }) => ({ input: { prompt: `${input.prompt}: ${input.text}` } }))
    const agent = defineAgent({
      channels: {
        review: channelAdapter("review", {
          messages: false,
          triggers: {
            requested: defineChannelTrigger({
              input: v.strictObject({ prompt: v.string(), text: v.pipe(v.string(), v.trim()) }),
              invoke,
            }),
          },
        }),
      },
      invoker: {
        profiles: [
          { id: "default", kind: "customer", label: "Default" },
          { id: "technical", kind: "technical", label: "Technical" },
        ],
      },
      driver: { run: ({ input, invoker, context }) => {
        expect(invoker.id).toBe("technical")
        expect(context.get("channel")).toMatchObject({ meta: { source: "dev-loop" } })
        expect(input.abortSignal).toBeInstanceOf(AbortSignal)
        return input.prompt
      } },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()
    await configurePluginServer(plugin, server)

    for (const payload of [{ text: "  review this  " }, { text: "review this", unexpected: true }]) {
      const response = await invokeMiddleware(handlers, {
        agent: "review",
        payload,
        text: "Please review",
        invokerProfileId: "technical",
        meta: { source: "dev-loop" },
        trigger: "review.requested",
      }, agentInvocationStreamRoute, {
        "content-type": "application/json",
        [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
        ...await devLoopTokenHeaders(root),
      })
      const events = response.body.trim().split("\n").map(line => JSON.parse(line))
      if ("unexpected" in payload) {
        expect(events).toContainEqual(expect.objectContaining({ type: "error" }))
      } else {
        expect(events).toContainEqual({ text: "Please review: review this", type: "text-delta" })
      }
    }
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith(expect.anything(), { prompt: "Please review", text: "review this" })
  })

  it("derives built-in GitHub webhook dev input from webhook payload", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-github-payload-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review.ts"), "export default {}", "utf8")

    const { github } = await import("../src/channels.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const agent = defineAgent({
      channels: {
        github: github({ pullRequest: { reply: false, workspace: false }, webhooks: { secret: () => "secret-token" } }),
      },
      driver: { run: ({ context, input }) => {
          const github = context.get("github")
          const pullRequest = context.get("pullRequest")
          return `context ${github?.repository}#${pullRequest?.pullRequest.number} ${github?.command} ${input.prompt}`
        } },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "review",
      payload: {
        github: { event: "issue_comment" },
        payload: {
          action: "created",
          comment: {
            body: "/review",
            id: 123,
            user: { login: "maxi" },
          },
          issue: {
            number: 709,
            pull_request: {
              html_url: "https://github.com/quiverdk/portal/pull/709",
              url: "https://api.github.com/repos/quiverdk/portal/pulls/709",
            },
          },
          repository: { full_name: "quiverdk/portal" },
        },
      },
      trigger: "github.webhook",
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "review", trigger: "github.webhook", type: "start" }),
      { text: expect.stringContaining("context quiverdk/portal#709 /review Work on PR #709 in quiverdk/portal."), type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
  })

  it("accepts declared workspace agent names as dev loop aliases", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-alias-")
    await mkdir(join(root, "server", "agents", "review"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review", "agent.ts"), "export default {}", "utf8")

    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const headers = {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
    }
    const agent = defineAgent({
      name: "summary",
      driver: { run: () => "ok" },
      workspace: {},
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const discovery = await invokeMiddleware(handlers, {}, agentInvocationStreamRoute, {
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    }, "GET")
    expect(JSON.parse(discovery.body)).toMatchObject({
      agents: [{
        aliases: ["summary"],
        name: "review",
      }],
    })

    for (const name of ["summary", "review"]) {
      const response = await invokeMiddleware(handlers, {
        agent: name,
        messages: [{
          id: "user-1",
          parts: [{ text: "hello", type: "text" }],
          role: "user",
        }],
      }, agentInvocationStreamRoute, { ...headers, ...await devLoopTokenHeaders(root) })
      const events = response.body
        .trim()
        .split("\n")
        .map(line => JSON.parse(line))

      expect(events).toEqual([
        expect.objectContaining({ agent: "review", type: "start" }),
        expect.objectContaining({ id: "workspace.prepare:summary", phase: "workspace.prepare", status: "started", type: "progress" }),
        expect.objectContaining({ durationMs: expect.any(Number), id: "workspace.prepare:summary", phase: "workspace.prepare", status: "completed", type: "progress" }),
        { text: "ok", type: "text-delta" },
        { type: "finish" },
        { type: "done" },
      ])
    }
  })

  it("prefers exact dev loop agent names over aliases", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-exact-name-")
    await mkdir(join(root, "server", "agents", "review"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review", "agent.ts"), "export default {}", "utf8")
    await writeFile(join(root, "server", "agents", "summary.ts"), "export default {}", "utf8")

    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const headers = {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
    }
    const aliasAgent = defineAgent({
      name: "summary",
      driver: { run: () => "alias" },
      workspace: {},
    })
    const exactAgent = defineAgent({
      driver: { run: () => "exact" },
    })
    const { handlers, server } = createFakeServer(root, { default: aliasAgent })
    server.ssrLoadModule.mockImplementation(async (...args: unknown[]) => String(args[0] || "").includes("/summary.ts")
      ? { default: exactAgent }
      : { default: aliasAgent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "summary",
      messages: [{
        id: "user-1",
        parts: [{ text: "hello", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, { ...headers, ...await devLoopTokenHeaders(root) })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "summary", type: "start" }),
      { text: "exact", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
  })

  it("previews trigger Channel Delivery Effects for Agent Dev Loop channel invocations", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-effects-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "review.ts"), "export default {}", "utf8")

    const { channelAdapter } = await import("../src/channels.ts")
    const { defineAgent, defineCapability, runAgentTrigger } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const reactionEffect = vi.fn()
    const replyEffect = vi.fn()
    let abortSignal: AbortSignal | undefined
    let timeout: unknown
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          id: "review-output",
          prepare: context => {
            context.delivery.effect({ kind: "reaction", payload: "queued" })
            context.delivery.finishEffect(() => ({ kind: "reply", payload: "capability-finished" }))
          },
        }),
      ],
      channels: {
        github: channelAdapter("github", {
          [channelDeliveryHandlers]: { reaction: reactionEffect, reply: replyEffect },
          messages: false,
          triggers: {
            webhook: {
              invoke: (context, input) => ({
                delivery: {
                  finishEffects: () => ({ kind: "reply", payload: "finished" }),
                },
                input,
                run: { channelId: context.trigger.channelId, origin: "github", runId: "github-run" },
              }),
            },
          },
        }),
      },
      driver: { run: ({ input }) => {
          abortSignal = input.abortSignal
          timeout = input.timeout
          return "Review completed."
        } },
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await expect(runAgentTrigger(agent, { memo: vi.fn(), runtime: "unknown" as const, waitUntil: vi.fn() }, "github.webhook", {})).resolves.toBe("Review completed.")
    expect(reactionEffect).toHaveBeenCalledOnce()
    expect(replyEffect).toHaveBeenCalledTimes(2)
    reactionEffect.mockClear()
    replyEffect.mockClear()

    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      agent: "review",
      payload: { prompt: "review" },
      timeout: 1234,
      trigger: "github.webhook",
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: "review", trigger: "github.webhook", type: "start" }),
      expect.objectContaining({ channelId: "github", effect: { kind: "reaction", payload: "queued" }, type: "delivery-preview" }),
      expect.objectContaining({ channelId: "github", effect: { kind: "reply", payload: "finished" }, type: "delivery-preview" }),
      expect.objectContaining({ channelId: "github", effect: { kind: "reply", payload: "capability-finished" }, type: "delivery-preview" }),
      { text: "Review completed.", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ]))
    expect(reactionEffect).not.toHaveBeenCalled()
    expect(replyEffect).not.toHaveBeenCalled()
    expect(abortSignal).toBeInstanceOf(AbortSignal)
    expect(timeout).toBeUndefined()
  })

  it("serves plain Agent Definitions from the Agent Invocation Stream endpoint", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-plain-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "ping.ts"), "export default {}", "utf8")

    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    let abortSignal: AbortSignal | undefined
    const agent = defineAgent({
      driver: { run: ({ input }) => {
          abortSignal = input.abortSignal
          return { text: `plain ${input.messages?.[0] ? getMessageText(input.messages[0]) : ""}` }
        } },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      messages: [{
        id: "user-1",
        parts: [{ text: "ping", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "ping", type: "start" }),
      { text: "plain ping", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
    expect(events[0]).not.toHaveProperty("trigger")
    expect(abortSignal).toBeInstanceOf(AbortSignal)
  })

  it("blocks browser-safe POSTs to the Agent Invocation Stream endpoint", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-guard-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { chat } = await import("../src/capabilities.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const { handlers, server } = createFakeServer(root, {
      default: defineAgent({
        capabilities: [chat()],
        driver: { run: () => "unused" },
      }),
    })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      messages: [{
        id: "user-1",
        parts: [{ text: "hello", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute)

    expect(response.statusCode).toBe(403)
  })

  it("blocks Agent Invocation Stream discovery before loading agents", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-get-guard-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { chat } = await import("../src/capabilities.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const { handlers, server } = createFakeServer(root, {
      default: defineAgent({
        capabilities: [chat()],
        driver: { run: () => "unused" },
      }),
    })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {}, agentInvocationStreamRoute, {}, "GET")

    expect(response.statusCode).toBe(403)
    expect(server.ssrLoadModule).not.toHaveBeenCalled()
  })

  it("serves Agent inspection through the guarded Agent Dev Loop endpoint", async () => {
    const root = await createTempRoot("vitehub-agent-inspection-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const { handlers, server } = createFakeServer(root, {
      default: defineAgent({
        capabilities: ({ invoker }) => invoker.kind === "inspection"
          ? [defineCapability({ id: "inspection-only", tools: { inspect: { name: "inspect" } } })]
          : [],
        name: "support",
        driver: { run: () => "ok" },
      }),
    })

    await configurePluginServer((await import("../src/vite.ts")).hubAgent(), server)

    const response = await invokeMiddleware(
      handlers,
      {},
      `${agentInvocationStreamRoute}?inspect=1&agent=support`,
      { [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue, ...await devLoopTokenHeaders(root) },
      "GET",
    )

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({
      inspection: {
        config: { driver: { kind: "run" } },
        name: "support",
        tools: [{ name: "inspection-only" }],
      },
      root,
    })
  })

  it("initializes standalone Agent cancellation credentials before discovery", async () => {
    const root = await createTempRoot("vitehub-agent-cancel-discovery-")
    try {
      const { hubAgent } = await import("../src/vite.ts")
      const { agentInvocationsDevHeader, agentInvocationsDevRoute, agentInvocationsDevRuntimeRoute, agentInvocationsDevTokenServerHeader } = await import("../src/invocations-dev.ts")
      const { readWorkspaceDevToken, workspaceDevTokenHeader, workspaceDevTokenServerId } = await import("@vite-hub/workspace/server")
      const serverId = workspaceDevTokenServerId(3000)
      expect(await readWorkspaceDevToken(root, { serverId })).toBeUndefined()
      const { handlers, server } = createFakeServer(root, {})
      const dispatchFetch = vi.fn(async (_request: Request) => Response.json({ outcome: "not-found" }))

      // No Workspace plugin participates in this standalone Agent setup.
      const plugin = hubAgent()
      if (typeof plugin.configResolved === "function") {
        await plugin.configResolved.call({} as never, { command: "serve", root, server: { port: 3000 } } as never)
      }
      await configurePluginServer(plugin, { ...server, environments: { nitro: { dispatchFetch } } })
      const discovery = await invokeMiddleware(handlers, {}, agentInvocationsDevRoute, {
        [agentInvocationsDevHeader]: "1",
      }, "GET")
      expect(discovery.statusCode).toBe(200)
      expect(JSON.parse(discovery.body)).toEqual({ root, runtime: "nitro", workspaceDevTokenServerId: serverId })

      const token = await readWorkspaceDevToken(root, { serverId })
      if (!token) throw new Error("Discovery must publish a readable private token")
      const body = { id: "ainv_missing", operation: "cancel" }
      const headers = { "content-type": "application/json", [agentInvocationsDevHeader]: "1", [agentInvocationsDevTokenServerHeader]: serverId }
      expect((await invokeMiddleware(handlers, body, agentInvocationsDevRoute, headers)).statusCode).toBe(403)
      expect(dispatchFetch).not.toHaveBeenCalled()

      const response = await invokeMiddleware(handlers, body, agentInvocationsDevRoute, {
        ...headers,
        [workspaceDevTokenHeader]: token,
      })
      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body)).toEqual({ outcome: "not-found" })
      const request = dispatchFetch.mock.calls[0]![0]
      expect(new URL(request.url).pathname).toBe(agentInvocationsDevRuntimeRoute)
      expect(request.headers.get(workspaceDevTokenHeader)).toBe(token)
      expect(request.headers.get(agentInvocationsDevTokenServerHeader)).toBe(serverId)
      expect(await request.json()).toEqual(body)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("provides generated runtime Capabilities to Agent Dev Loop invocations", async () => {
    const root = await createTempRoot("vitehub-agent-dev-runtime-capabilities-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "calories.ts"), "export default {}", "utf8")
    await installStubPackages(root, ["@vite-hub/database/runtime/registry"])

    const { db } = await import("../src/capabilities.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const initialAgentDb = { query: vi.fn() }
    let agentDb = initialAgentDb
    const runtimeDbs: unknown[] = []
    let runtimeSchedule: unknown = "unset"
    const agent = defineAgent({
      capabilities: [db()],
      driver: {
        run: ({ capabilities }) => {
          runtimeDbs.push(capabilities?.db)
          runtimeSchedule = capabilities?.schedule
          return "ok"
        },
      },
    })
    const { handlers, server } = createFakeServer(root, { default: agent })
    server.ssrLoadModule.mockImplementation(async (...args: unknown[]) => {
      if (args[0] === "@vite-hub/database/runtime/registry") return { agentDb }
      return { default: agent }
    })
    const plugin = (await import("../src/vite.ts")).hubAgent()
    if (typeof plugin.configResolved === "function") {
      // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
      await plugin.configResolved.call({} as never, {
        command: "serve",
        plugins: [{ name: "@vite-hub/database/vite" }, { name: "@vite-hub/schedule/vite" }],
        root,
        server: { port: 3000 },
      } as never)
    }
    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      messages: [{
        id: "user-1",
        parts: [{ text: "hello", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })

    expect(response.body.trim().split("\n").map(line => JSON.parse(line))).toEqual([
      expect.objectContaining({ agent: "calories", type: "start" }),
      { text: "ok", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
    expect(server.ssrLoadModule).toHaveBeenCalledWith("@vite-hub/database/runtime/registry")
    expect(runtimeDbs).toEqual([initialAgentDb])
    expect(runtimeSchedule).toBeUndefined()
    expect(server.ssrLoadModule).not.toHaveBeenCalledWith("#vitehub/schedule/registry")

    const refreshedAgentDb = { query: vi.fn() }
    agentDb = refreshedAgentDb
    await invokeMiddleware(handlers, {
      messages: [{ id: "user-2", parts: [{ text: "again", type: "text" }], role: "user" }],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    expect(runtimeDbs).toEqual([initialAgentDb, refreshedAgentDb])
  })


  it("consumes Response outputs from the Agent Invocation Stream endpoint", async () => {
    const root = await createTempRoot("vitehub-agent-invocation-stream-response-")
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")

    const { chat } = await import("../src/capabilities.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { agentInvocationStreamHeader, agentInvocationStreamHeaderValue, agentInvocationStreamRoute } = await import("../src/invocation-stream.ts")
    const finish = vi.fn()
    const { handlers, server } = createFakeServer(root, {
      default: defineAgent({
        capabilities: [chat()],
        hooks: { "agent:finish": finish },
        driver: { run: () => new Response("hello from response") },
      }),
    })
    const plugin = (await import("../src/vite.ts")).hubAgent()

    await configurePluginServer(plugin, server)

    const response = await invokeMiddleware(handlers, {
      messages: [{
        id: "user-1",
        parts: [{ text: "hello", type: "text" }],
        role: "user",
      }],
    }, agentInvocationStreamRoute, {
      "content-type": "application/json",
      [agentInvocationStreamHeader]: agentInvocationStreamHeaderValue,
      ...await devLoopTokenHeaders(root),
    })
    const events = response.body
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))

    expect(events).toEqual([
      expect.objectContaining({ agent: "support", trigger: "chat.message", type: "start" }),
      { text: "hello from response", type: "text-delta" },
      { type: "finish" },
      { type: "done" },
    ])
    expect(finish).toHaveBeenCalledTimes(1)
  })


})


it.each([
  ['export default process.env.USE_WORKSPACE ? defineAgent({ workspace: {} }) : defineAgent({})', true],
  ['export default process.env.USE_WORKSPACE ? defineAgent({}) : defineAgent({ workspace: {} })', true],
  ['const notes = defineAgent({ workspace: {} }); const plain = defineAgent({}); const agent = enabled ? notes : plain; export default agent', true],
  ['export default enabled ? (other ? defineAgent({}) : defineAgent({ workspace: {} })) : defineAgent({})', true],
  ['const helper = defineAgent({ workspace: {} }); export default enabled ? defineAgent({}) : defineAgent({})', false],
  ['export default enabled ? defineAgent({}) : defineAgent({}); const helper = defineAgent({ workspace: {} })', false],
  ['export default defineAgent({ driver: enabled ? { workspace: {} } : {} })', false],
  ['import { defineAgent as makeAgent } from "vite-hub/agent"; export default makeAgent({ workspace: {} })', true],
  ['import { defineAgent as makeAgent } from "vite-hub/agent"; const notes = makeAgent({ workspace: {} }); export default makeAgent({ extends: notes })', false],
  ['import { defineAgent as makeAgent } from "vite-hub/agent"; export default makeAgent({})', false],
  ['export default defineAgent<{ load: () => Promise<void> }>({ workspace: {} })', true],
  ['export default defineAgent<{ load: () => Promise<void> }>({})', false],
  ['export default <AgentDefinition>defineAgent({ workspace: {} })', true],
  ['export default (<AgentDefinition>defineAgent({ workspace: {} }))', true],
  ['const agent = defineAgent({ workspace: {} }); export default (<AgentDefinition>(agent))', true],
  ['export default <AgentDefinition<{ load: () => Promise<void> }>>defineAgent({ workspace: {} })', true],
  ['export default (<AgentDefinition>defineAgent({}))', false],
  ['export default defineAgent({ description: "}", workspace: {} })', true],
  ["export default defineAgent({ description: `}`, workspace: {} })", true],
  ['export default defineAgent({ pattern: /[}]/, workspace: {} })', true],
  ['const helper = defineAgent({}); export default defineAgent({ workspace: {} })', true],
  ['const helper = defineAgent({ workspace: {} }); export default defineAgent({})', false],
  ['export default defineAgent({ extends: defineAgent({ workspace: {} }) })', false],
  ['const notes = defineAgent({ workspace: {} }); export default defineAgent({ extends: notes })', false],
  ['const notes = defineAgent({}); const unrelated = { notes: defineAgent({ workspace: {} }) }; export default defineAgent({ extends: notes })', false],
  ['export default defineAgent({ driver: { providerSettings: { workspace: {} } } })', false],
])("discovers Workspace ownership from the selected exported Agent: %s", async (source, workspace) => {
  const root = await createTempRoot("vitehub-agent-preset-discovery-")
  try {
    const folder = join(root, "server", "agents", "notes")
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, "agent.ts"), source)
    const definitions = discoverAgentDefinitions({ mode: "server-agents", scanDirs: [join(root, "server")] })
    expect(definitions).toHaveLength(1)
    expect(definitions[0].workspace).toBe(workspace ? "notes" : undefined)
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
