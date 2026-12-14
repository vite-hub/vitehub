import type { Turn } from "ai-harnesses"
import { expect, it } from "vitest"

const form = {
  mode: "form",
  requestedSchema: {
    type: "object",
    required: ["confirm"],
    properties: { confirm: { type: "string", enum: ["deny", "allow_once"] } },
  },
}

function request(id: string, method: string, params: object) {
  return { id, method, params: { threadId: "thread", turnId: "turn", ...params } }
}

function protocol() {
  const replies: unknown[] = []
  return {
    replies,
    send(frame: unknown) { replies.push(frame) },
    async* messages() {
      yield request("command", "item/commandExecution/requestApproval", { command: "echo hello" })
      yield request("network", "item/commandExecution/requestApproval", { networkApprovalContext: { host: "example.test", protocol: "https" } })
      yield request("external", "mcpServer/elicitation/request", { ...form, serverName: "external" })
      yield request("local", "mcpServer/elicitation/request", { ...form, serverName: "app" })
      yield request("unsupported", "mcpServer/elicitation/request", {
        mode: "form", serverName: "external",
        requestedSchema: { type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } },
      })
      yield { method: "turn/completed", params: { threadId: "thread", turn: { id: "turn", status: "completed" } } }
    },
  }
}

it.each([true, false])("keeps Codex approval policy and form responses with full access=%s", async (fullAccess) => {
  const adapter = new URL("./codex-turn.js", import.meta.resolve("ai-harnesses"))
  const { codexTurn }: { codexTurn: (rpc: ReturnType<typeof protocol>, threadId: string, turnId: string, server: string, fullAccess: boolean) => Turn } = await import(adapter.href)
  const rpc = protocol()
  const turn = codexTurn(rpc, "thread", "turn", "app", fullAccess)
  const prompted: string[] = []
  for await (const event of turn.events) {
    if (event.type !== "approval") continue
    prompted.push(event.id)
    await turn.respond(event.id, { approved: event.id !== "network" && event.id !== "local" })
  }
  expect(prompted).toEqual(fullAccess ? ["network", "local", "unsupported"] : ["command", "network", "external", "local", "unsupported"])
  expect(rpc.replies).toEqual([
    { id: "command", result: { decision: "accept" } },
    { id: "network", result: { decision: "decline" } },
    { id: "external", result: { action: "accept", content: { confirm: "allow_once" }, _meta: null } },
    { id: "local", result: { action: "decline", content: null, _meta: null } },
    { id: "unsupported", result: { action: "decline", content: null, _meta: null } },
  ])
})
