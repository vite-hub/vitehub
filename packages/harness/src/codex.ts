/**
 * Start a Codex app-server for one inspection or session. The cursor is
 * Codex's native thread ID. Only a missing rollout permits a fresh thread.
 * Images travel over stdin so the same input works through a remote launcher.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connectCodex, identifier, record, type CodexConnection, type CodexLaunch } from "./codex-rpc.ts"
import { codexTurn, textInput } from "./codex-turn.ts"
import type { Harness, Session } from "./index.ts"

function quotaWindows(limits: unknown) {
  if (!limits) return []
  const quota = record(limits)
  return ["primary", "secondary"].flatMap((id) => {
    if (!quota[id]) return []
    const window = record(quota[id])
    if (typeof window.usedPercent !== "number") return []
    const minutes = typeof window.windowDurationMins === "number" ? window.windowDurationMins : undefined
    const kind = minutes === 10080 ? "weekly" as const : minutes === 300 ? "session" as const : "other" as const
    return [{
      id, kind, label: kind === "weekly" ? "Weekly" : kind === "session" ? "5 hours" : id,
      usedPercent: window.usedPercent, windowDurationMins: minutes,
      resetsAt: typeof window.resetsAt === "number" ? new Date(window.resetsAt * 1000).toISOString() : undefined,
    }]
  })
}

async function catalog(rpc: CodexConnection) {
  const models = []
  let cursor
  do {
    const page = await rpc.request("model/list", { cursor, includeHidden: true })
    if (!Array.isArray(page.data)) return
    for (const entry of page.data) {
      const model = record(entry)
      models.push({ slug: model.model ?? model.id, aliases: [model.id] })
    }
    cursor = page.nextCursor
  } while (cursor)
  return models
}

async function inspect(options: CodexLaunch) {
  const rpc = connectCodex(options)
  try {
    await rpc.initialize()
    const { account, requiresOpenaiAuth } = await rpc.request("account/read", { refreshToken: false })
    const status = account || requiresOpenaiAuth === false ? "authenticated" : "unauthenticated"
    const limits = await rpc.request("account/rateLimits/read", {}).catch(() => undefined)
    const windows = quotaWindows(limits?.rateLimits)
    const unavailable = windows.length ? undefined : { reason: limits ? "unsupported" as const : "probeFailed" as const }
    const models = await catalog(rpc).catch(() => undefined)
    options.signal?.throwIfAborted()
    const checkedAt = new Date().toISOString()
    return {
      enabled: true, installed: true, status: "ready", auth: { status }, checkedAt,
      usageLimits: { checkedAt, windows, unavailable },
      models,
    }
  }
  finally {
    await rpc.close()
  }
}

const policies = {
  "approval-required": { approvalPolicy: "untrusted", sandbox: "read-only", sandboxPolicy: { type: "readOnly" } },
  "auto-accept-edits": { approvalPolicy: "on-request", sandbox: "workspace-write", sandboxPolicy: { type: "workspaceWrite" } },
  "full-access": {
    approvalPolicy: { granular: { mcp_elicitations: true, request_permissions: false, rules: false, sandbox_approval: false, skill_approval: false } },
    sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" },
  },
}

async function images(directory: string, attachments: Parameters<Session["start"]>[0]["attachments"]) {
  if (!attachments?.length) return []
  const files = await readdir(directory)
  return Promise.all(attachments.filter(file => /^image\/(gif|jpeg|png|webp)$/.test(file.mimeType)).map(async ({ id, mimeType }) => {
    const file = files.find(name => name.startsWith(id + "."))
    if (!file) throw new Error("Missing Codex image attachment")
    const data = await readFile(join(directory, file), "base64")
    return { type: "image", url: `data:${mimeType};base64,${data}` }
  }))
}

export const nativeCodex: Harness<CodexLaunch, Awaited<ReturnType<typeof inspect>>> = {
  inspect,
  async open(options) {
    const { cwd, model, cursor, skillRoots } = options
    const rpc = connectCodex(options, cwd)
    const directory = mkdtemp(join(tmpdir(), "codex-attachments-"))
    let closing: Promise<void> | undefined
    function close() {
      return closing ??= Promise.all([rpc.close(), directory.then(path => rm(path, { recursive: true, force: true }))]).then(() => undefined)
    }
    options.onConnect({ close })
    try {
      const attachmentsDirectory = await directory
      await rpc.initialize()
      const mcp = await options.mcp?.()
      if (skillRoots?.length) await rpc.request("skills/extraRoots/set", { extraRoots: skillRoots })
      const policy = policies[options.runtimeMode]
      const approvals = { approvalPolicy: options.approvalPolicy ?? policy.approvalPolicy, approvalsReviewer: "user" }
      const params = {
        cwd, model, ...approvals, sandbox: policy.sandbox,
        config: mcp && { mcp_servers: { "t3-code": { url: mcp.endpoint, http_headers: { Authorization: mcp.authorizationHeader } } } },
      }
      let result
      if (typeof cursor === "string" && cursor) {
        try {
          result = await rpc.request("thread/resume", { ...params, threadId: cursor, excludeTurns: true })
        }
        catch (error) {
          if (!(error instanceof Error && /no rollout found|thread (?:not found|does not exist)|unknown thread/i.test(error.message))) throw error
        }
      }
      result ??= await rpc.request("thread/start", params)
      const threadId = identifier(record(result.thread).id)
      return {
        id: options.threadId, cursor: threadId, resumed: cursor === threadId,
        capabilities: { steer: true }, attachmentsDirectory, cwd,
        model: typeof result.model === "string" ? result.model : model,
        close,
        async start({ text, attachments }) {
          const input = [textInput(text), ...await images(attachmentsDirectory, attachments)]
          const { turn } = await rpc.request("turn/start", {
            threadId, input, model, ...approvals, sandboxPolicy: options.sandboxPolicy ?? policy.sandboxPolicy,
          })
          return codexTurn(rpc, threadId, identifier(record(turn).id))
        },
      }
    }
    catch (error) {
      await close()
      throw error
    }
  },
}
