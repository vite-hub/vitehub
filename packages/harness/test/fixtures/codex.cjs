#!/usr/bin/env node
const { appendFileSync } = require("node:fs")
const { createInterface } = require("node:readline")

const log = value => appendFileSync(process.env.LOG, JSON.stringify(value) + "\n")
const send = value => console.log(JSON.stringify(value))
const threadId = "thread"
const turnId = "active"
const event = (method, params, id) => send({ id, method, params: { threadId, turnId, ...params } })
const complete = status => event("turn/completed", { turn: { id: turnId, status } })

log({ args: process.argv.slice(2), gateway: process.env.GATEWAY, home: process.env.CODEX_HOME })
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line)
  log(frame)
  const { id, method, params } = frame
  if (id === undefined) return
  const reply = result => send({ id, result })
  switch (method) {
    case "initialize":
      if (process.env.SCENARIO === "disconnect") return process.exit(1)
      return reply({})
    case "account/read":
      return reply({ account: { type: "chatgpt" } })
    case "account/rateLimits/read":
      return reply({ rateLimits: { primary: { usedPercent: 35, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 100, windowDurationMins: 10080 } } })
    case "model/list":
      return reply(params.cursor ? { data: [{ id: "other" }] } : { data: [{ id: "model", model: "fixture" }], nextCursor: "next" })
    case "thread/resume":
      if (params.threadId === "missing") return send({ id, error: { message: "no rollout found for thread" } })
      if (params.threadId === "busy") return send({ id, error: { message: "Thread is busy" } })
      return reply({ thread: { id: threadId } })
    case "thread/start":
      return reply({ thread: { id: threadId } })
    case "turn/start": {
      event("turn/completed", { turn: { id: "stale", status: "completed" }, turnId: "stale" })
      event("item/agentMessage/delta", { threadId: "other", itemId: "other", delta: "unrelated" })
      const item = { type: "agentMessage", id: "a", phase: "commentary" }
      event("item/started", { item })
      event("item/agentMessage/delta", { itemId: item.id, delta: "Checking" })
      event("item/completed", { item: { ...item, text: "Checking" } })
      reply({ turn: { id: turnId } })
      if (process.env.SCENARIO === "interrupt") return
      event("item/commandExecution/requestApproval", { command: "pwd" }, 7)
      return
    }
    case "turn/steer":
      return reply({ turnId: params.input[0].text === "late" ? "other" : turnId })
    case "turn/interrupt":
      reply({})
      return complete("interrupted")
    case undefined: {
      event("serverRequest/resolved", { requestId: id })
      if (id === 7) return event("item/tool/requestUserInput", { questions: [{ id: "scope" }] }, "q")
      const item = { id: "tool", type: "mcpToolCall", tool: "lookup", arguments: { scope: "workspace" } }
      event("item/started", { item })
      event("item/completed", { item: { ...item, result: "ok", durationMs: 42 } })
      event("item/reasoning/summaryTextDelta", { itemId: "r", summaryIndex: 0, delta: "Thinking" })
      event("item/completed", { item: { id: "answer", type: "agentMessage", phase: "final_answer", text: "Ready" } })
      const last = { inputTokens: 10, outputTokens: 4, cachedInputTokens: 2, reasoningOutputTokens: 1, cacheWriteInputTokens: 3, totalTokens: 14 }
      event("thread/tokenUsage/updated", { responseId: "r2", tokenUsage: { last, total: { totalTokens: 28 } } })
      return complete("completed")
    }
    default:
      reply({})
  }
})
