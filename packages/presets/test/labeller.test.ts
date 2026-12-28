import { describe, expect, it, vi } from "vitest"

import { defineAgent } from "@vite-hub/agent"
import { gmail } from "@vite-hub/channels/adapters"
import { ask } from "@vite-hub/gateways"
import { runAgentWithContext } from "@vite-hub/agent/server/internal"
import { cleanupLabeller, labeller } from "../src/labeller.ts"

vi.mock("@vite-hub/channels/adapters", async (original) => {
  const adapters = await original<typeof import("@vite-hub/channels/adapters")>()
  return { ...adapters, gmail: vi.fn(adapters.gmail) }
})

const message = {
  attachments: [],
  body: "Your invoice is ready",
  cc: [],
  date: "2026-10-10T18:55:00.000Z",
  from: "billing@example.test",
  headers: { "list-id": "billing.example.test" },
  id: "m1",
  labelIds: ["INBOX"],
  snippet: "Your invoice is ready",
  subject: "Invoice 42",
  threadId: "t1",
  to: ["me@example.test"],
}

function configured(options: Record<string, unknown> = {}) {
  return defineAgent({ extends: labeller, options: {
    labels: { Receipts: { description: "Purchases" }, Work: { description: "Work" } },
    ...options,
  } })
}

describe("labeller preset", () => {
  it("imports the template and validates consumer label counts", () => {
    expect(labeller).toBeDefined()
    expect(() => configured({ labels: {} })).toThrow(/between 1 and 254 labels/)
    const labels = Object.fromEntries(Array.from({ length: 254 }, (_, index) => [`Label${index}`, {}]))
    expect(() => configured({ labels })).not.toThrow()
    expect(() => configured({ labels: { ...labels, Extra: {} } })).toThrow(/between 1 and 254 labels/)
  })

  it("matches documented escaped literals without treating them as wildcards", async () => {
    const agent = configured({ rules: { receipts: { from: ["/billing\\./i"], label: "Receipts" } } })
    const intercept = (agent as unknown as { intercept: (context: { context: { get: (key: string) => unknown } }) => unknown }).intercept
    expect(await intercept({ context: { get: () => ({ ...message, from: "BILLING.example.test" }) } })).toEqual({ label: "Receipts", rule: "receipts" })
    expect(await intercept({ context: { get: () => message } })).toBeUndefined()
  })

  it.each(["/^(a+)+$/", "/a*/", "/a{2}/", "/[a-z]/", "/\\1/", "/\\d/", "/a/ii"])("rejects unsafe or invalid regex pattern %s", (pattern) => {
    expect(() => configured({ rules: { bad: { body: pattern, label: "Receipts" } } })).toThrow(/regex patterns|regex pattern/)
  })

  it.each(["/invoice\\+/", "/invoice\\(/", "/invoice\\\\/"])("accepts escaped regex punctuation %s", (pattern) => {
    expect(() => configured({ rules: { receipt: { subject: pattern, label: "Receipts" } } })).not.toThrow()
  })

  it("uses the first matching rule before Jev", async () => {
    const agent = configured({ rules: {
      receipts: { subject: "invoice", label: "Receipts", archive: true },
      work: { from: "example.test", label: "Work" },
    } })
    const intercept = (agent as unknown as { intercept: (context: { context: { get: (key: string) => unknown } }) => unknown }).intercept
    expect(await intercept({ context: { get: () => message } })).toEqual({ label: "Receipts", rule: "receipts" })
  })

  it("checks cheap header and label fields before body and reuses lowercased body across rules", async () => {
    const agent = configured({ rules: {
      wrongLabel: { hasLabel: "STARRED", body: "invoice", label: "Work" },
      wrongList: { listId: "other.example.test", body: "invoice", label: "Work" },
      wrongHeader: { header: { "x-custom": "match" }, body: "invoice", label: "Work" },
      firstBody: { body: "missing-phrase", label: "Work" },
      secondBody: { body: "YOUR INVOICE", not: { body: "exclude-me" }, label: "Receipts" },
    } })
    const intercept = (agent as unknown as { intercept: (context: { context: { get: (key: string) => unknown } }) => unknown }).intercept
    expect(await intercept({ context: { get: () => message } })).toEqual({ label: "Receipts", rule: "secondBody" })
  })

  it("matches Gmail's authentication results and calendar parts", async () => {
    const agent = configured({ rules: {
      invite: { calendar: true, label: "Work" },
      verified: { authentication: { dmarc: "pass", spf: ["pass"] }, from: "billing@", label: "Receipts" },
    } })
    const intercept = (agent as unknown as { intercept: (context: { context: { get: (key: string) => unknown } }) => unknown }).intercept
    const run = (extra: object) => intercept({ context: { get: () => ({ ...message, ...extra }) } })
    expect(await run({ calendar: true })).toEqual({ label: "Work", rule: "invite" })
    expect(await run({ authentication: { dmarc: "pass", spf: "pass" } })).toEqual({ label: "Receipts", rule: "verified" })
    expect(await run({ authentication: { dmarc: "fail", spf: "pass" } })).toBeUndefined()
    expect(await run({})).toBeUndefined()
    const absent = configured({ rules: { unverified: { not: { authentication: { dmarc: "pass" } }, label: "Work" } } })
    const intercept2 = (absent as unknown as { intercept: (context: { context: { get: (key: string) => unknown } }) => unknown }).intercept
    expect(await intercept2({ context: { get: () => message } })).toEqual({ label: "Work", rule: "unverified" })
    expect(() => configured({ rules: { bad: { authentication: { arc: "pass" }, label: "Work" } } })).toThrow()
    expect(() => configured({ rules: { bad: { calendar: "yes", label: "Work" } } })).toThrow()
  })

  it("rejects unsafe configuration and keeps destructive defaults off", async () => {
    expect(configured().options.dryRun).toBe(true)
    expect(configured().options.minConfidence).toBe(0.6)
    expect(configured().options.trashEnabled).toBe(false)
    const attempt = (options: Record<string, unknown>) => Promise.resolve().then(() => runAgentWithContext(configured(options), { runtime: "unknown", memo: () => undefined, waitUntil: () => {} } as never, { prompt: "test" }))
    await expect(attempt({ labels: { none: {} } })).rejects.toThrow(/reserved or invalid/)
    await expect(attempt({ labels: { Work: {} }, rules: { bad: { label: "Missing" } } })).rejects.toThrow(/undeclared label/)
    await expect(attempt({ labels: { Work: {} }, rules: { bad: { subject: "" } } })).rejects.toThrow(/non-empty strings/)
    await expect(attempt({ labels: { Work: {} }, rules: { bad: { archive: true } } })).rejects.toThrow(/must declare a label/)
  })

  it.each(["archive", "read", "star", "trash"])("rejects non-boolean %s flags from untyped options", (flag) => {
    for (const value of ["false", "true", 0, 1, null, {}, []]) {
      expect(() => configured({ actions: { Receipts: { [flag]: value } } })).toThrow(/must be a boolean/)
      expect(() => configured({ rules: { receipt: { label: "Receipts", [flag]: value } } })).toThrow(/must be a boolean/)
      expect(() => configured({ rules: { receipt: { not: { label: "Receipts", [flag]: value } } } })).toThrow(/must be a boolean/)
    }
  })

  it.each(["dryRun", "hideUnmanagedLabels", "relabel", "trashEnabled"])("rejects non-boolean %s policy options", (policy) => {
    for (const value of ["false", "true", 0, 1, null, {}, []]) {
      expect(() => configured({ [policy]: value })).toThrow(/must be a boolean/)
    }
  })

  it("keeps explicit false action flags disabled for matching rules", async () => {
    const calls: unknown[] = []
    const message = {
      channel: "gmail",
      modify: async (input: unknown) => { calls.push(["modify", input]) },
      trash: async () => { calls.push(["trash"]) },
    }
    const flags = { archive: false, read: false, star: false, trash: false }
    const agent = configured({
      actions: { Receipts: { archive: true, read: true, star: true, trash: true } },
      rules: { receipt: { label: "Receipts", ...flags } },
      trashEnabled: true,
    })
    const finish = agent.hooks?.["agent:finish"] as unknown as (event: { message: unknown, result: unknown }) => Promise<void>
    await finish({ message, result: { label: "Receipts", rule: "receipt" } })
    expect(calls).toEqual([["modify", { addLabels: ["Receipts"], removeLabels: [] }]])
  })

  it("still labels when an extension adds its own finish hook", async () => {
    const calls: unknown[] = []
    const message = { channel: "gmail", modify: async (input: unknown) => { calls.push(["modify", input]) } }
    const extension = defineAgent({
      extends: configured({ rules: { receipt: { subject: "invoice", label: "Receipts" } } }),
      hooks: { "agent:finish": () => { calls.push("extension") } },
    })
    const finish = extension.hooks?.["agent:finish"] as unknown as (event: { message: unknown, result: unknown }) => Promise<void>
    await finish({ message, result: { label: "Receipts", rule: "receipt" } })
    expect(calls).toEqual([["modify", { addLabels: ["Receipts"], removeLabels: [] }], "extension"])
  })

  it("rejects label colors outside Gmail's palette when the Agent is defined", () => {
    expect(configured().options.hideUnmanagedLabels).toBe(false)
    expect(() => configured({ labels: { Work: { color: { textColor: "#FFFFFF", backgroundColor: "#4A86E8" } } } })).not.toThrow()
    expect(() => configured({ labels: { Work: { color: { textColor: "#ffffff", backgroundColor: "#123456" } } } }))
      .toThrow(/label "Work" color backgroundColor "#123456" is not in Gmail's label palette/)
  })

  it("only writes for allowlisted labels with finite confidence", async () => {
    const calls: unknown[] = []
    const message = {
      channel: "gmail",
      modify: async (input: unknown) => { calls.push(["modify", input]) },
      trash: async () => { calls.push(["trash"]) },
    }
    const agent = configured({ actions: { Work: { archive: true, trash: true } }, trashEnabled: false })
    const finish = agent.hooks?.["agent:finish"] as unknown as (event: { message: unknown, result: unknown }) => Promise<void>
    for (const confidence of [undefined, Number.NaN, Infinity, -0.1, 1.1, "0.9"]) {
      await finish({ message, result: { label: { choice: "Work", confidence, probabilities: { Work: 0.99 } } } })
    }
    await finish({ message, result: { label: { choice: "Unknown", confidence: 1, probabilities: { Unknown: 1 } } } })
    await finish({ message, result: { label: { choice: "Work", confidence: 0.8, probabilities: { Work: 0.9 } } } })
    expect(calls).toEqual([["modify", { addLabels: ["Work"], removeLabels: ["INBOX"] }]])
  })

  it("gates Jev writes on answer confidence instead of label probability", async () => {
    const calls: unknown[] = []
    const message = {
      channel: "gmail",
      modify: async (input: unknown) => { calls.push(["modify", input]) },
    }
    const agent = configured({ actions: { Work: { archive: true } } })
    const finish = agent.hooks?.["agent:finish"] as unknown as (event: { message: unknown, result: unknown }) => Promise<void>
    await finish({ message, result: { label: { choice: "Work", confidence: 0.4, probabilities: { Work: 0.99 } } } })
    expect(calls).toEqual([])
    await finish({ message, result: { label: { choice: "Work", confidence: 0.6, probabilities: { Work: 0.5 } } } })
    expect(calls).toEqual([["modify", { addLabels: ["Work"], removeLabels: ["INBOX"] }]])
  })

  it("combines label, archive, read, and star into one modify call with the current Gmail IDs", async () => {
    const calls: unknown[] = []
    const agent = configured({
      actions: { Receipts: { archive: true, read: true, star: true } },
      rules: { receipts: { subject: "invoice", label: "Receipts" } },
    })
    const finish = agent.hooks?.["agent:finish"] as unknown as (event: { message: unknown, result: unknown }) => Promise<void>
    const inboxMessage = {
      channel: "gmail",
      data: { labelIds: ["INBOX", "UNREAD"] },
      modify: async (input: unknown) => { calls.push(["modify", input]) },
      trash: async () => { calls.push(["trash"]) },
    }
    await finish({ message: inboxMessage, result: { label: "Receipts", rule: "receipts" } })
    expect(calls).toEqual([["modify", { addLabels: ["Receipts", "STARRED"], currentLabelIds: ["INBOX", "UNREAD"], removeLabels: ["INBOX", "UNREAD"] }]])

    calls.length = 0
    const alreadyDone = {
      channel: "gmail",
      data: { labelIds: ["Label_42", "STARRED"] },
      modify: async (input: unknown) => { calls.push(["modify", input]) },
      trash: async () => { calls.push(["trash"]) },
    }
    await finish({ message: alreadyDone, result: { label: "Receipts", rule: "receipts" } })
    expect(calls).toEqual([["modify", { addLabels: ["Receipts"], currentLabelIds: ["Label_42", "STARRED"], removeLabels: [] }]])
  })

  it("folds label and trash into one modify call when trashEnabled is true", async () => {
    const calls: unknown[] = []
    const agent = configured({
      actions: { Receipts: { archive: true, trash: true } },
      rules: {
        bots: { from: "bots@example.test", label: "Work", trash: true },
        receipts: { subject: "invoice", label: "Receipts" },
      },
      trashEnabled: true,
    })
    const finish = agent.hooks?.["agent:finish"] as unknown as (event: { message: unknown, result: unknown }) => Promise<void>
    const inboxMessage = {
      channel: "gmail",
      data: { labelIds: ["INBOX", "UNREAD"] },
      modify: async (input: unknown) => { calls.push(["modify", input]) },
      trash: async () => { calls.push(["trash"]) },
    }
    await finish({ message: inboxMessage, result: { label: "Work", rule: "bots" } })
    expect(calls).toEqual([["modify", { addLabels: ["Work", "TRASH"], currentLabelIds: ["INBOX", "UNREAD"], removeLabels: ["INBOX"] }]])

    calls.length = 0
    await finish({ message: inboxMessage, result: { label: "Receipts", rule: "receipts" } })
    expect(calls).toEqual([["modify", { addLabels: ["Receipts", "TRASH"], currentLabelIds: ["INBOX", "UNREAD"], removeLabels: ["INBOX"] }]])

    calls.length = 0
    const archivedMessage = {
      channel: "gmail",
      data: { labelIds: ["Label_1"] },
      modify: async (input: unknown) => { calls.push(["modify", input]) },
      trash: async () => { calls.push(["trash"]) },
    }
    await finish({ message: archivedMessage, result: { label: "Work", rule: "bots" } })
    expect(calls).toEqual([["modify", { addLabels: ["Work", "TRASH"], currentLabelIds: ["Label_1"], removeLabels: [] }]])
  })

  it("offers Jev only the labels with a description", () => {
    const choice = vi.spyOn(ask, "choice")
    configured({
      labels: { GitHub: {}, Receipts: { description: "Purchases" } },
      rules: { github: { from: "notifications@github.com", label: "GitHub" } },
    })
    expect(choice.mock.lastCall?.[1]).toEqual({ Receipts: "Purchases", none: "No declared label clearly fits this email." })
    choice.mockRestore()
  })

  it("passes maxAttempts to the Gmail Channel", () => {
    configured({ maxAttempts: 3 })
    expect(vi.mocked(gmail).mock.lastCall?.[0]).toMatchObject({ maxAttempts: 3 })
    configured()
    expect(vi.mocked(gmail).mock.lastCall?.[0]).not.toHaveProperty("maxAttempts")
    expect(() => configured({ maxAttempts: 0 })).toThrow(/maxAttempts must be a positive integer/)
  })

  it("removes the other declared labels with relabel, and all of them when no label fits", async () => {
    const calls: unknown[] = []
    const message = {
      channel: "gmail",
      modify: async (input: unknown) => { calls.push(["modify", input]) },
    }
    const relabel = configured({ relabel: true, actions: { Work: { archive: true } } })
    const finish = relabel.hooks?.["agent:finish"] as unknown as (event: { message: unknown, result: unknown }) => Promise<void>
    await finish({ message, result: { label: { choice: "Work", confidence: 0.9 } } })
    await finish({ message, result: { label: { choice: "Work", confidence: 0.2 } } })
    await finish({ message, result: { label: "none" } })
    expect(calls).toEqual([
      ["modify", { addLabels: ["Work"], removeLabels: ["Receipts", "INBOX"] }],
      ["modify", { addLabels: [], removeLabels: ["Receipts", "Work"] }],
      ["modify", { addLabels: [], removeLabels: ["Receipts", "Work"] }],
    ])
    expect(configured().options.relabel).toBe(false)
    expect(() => configured({ relabel: "yes" })).toThrow(/relabel must be a boolean/)
  })

  it("passes the Gmail Connection to its Gmail Channel", () => {
    expect(configured({ connection: "google" }).options.connection).toBe("google")
    expect(() => configured({ client: async () => ({}), connection: "google" })).toThrow(/takes client or connection, not both/)
    expect(() => configured({ connection: " " })).toThrow(/connection must be the non-empty name of a Connection/)
  })

  it("keeps cleanup off until rules, apply, live mode, and trashEnabled are all set", async () => {
    const requests: string[] = []
    const client = async (request: { method: string, path: string }) => {
      requests.push(`${request.method} ${request.path}`)
      return request.path === "messages" ? { messages: [{ id: "m1" }] } : {}
    }
    expect(configured().options.cleanup).toEqual({})
    await expect(cleanupLabeller(configured({ client }), { apply: true })).resolves.toEqual({ applied: false, rules: [] })
    expect(requests).toEqual([])

    const cleanup = { receipts: { label: "Receipts", olderThan: 30 } }
    const preview = await cleanupLabeller(configured({ cleanup, client, dryRun: true }), { apply: true })
    expect(preview).toEqual({ applied: false, rules: [{ messageIds: ["m1"], query: 'label:"Receipts" older_than:30d -is:starred -in:trash', rule: "receipts", trashedIds: [] }] })
    await cleanupLabeller(configured({ cleanup, client, dryRun: false }))
    expect(requests).toEqual(["GET messages", "GET messages"])

    const trashOff = defineAgent({ extends: labeller, options: { labels: { Receipts: {} }, cleanup, client, dryRun: false } })
    await expect(cleanupLabeller(trashOff, { apply: true })).resolves.toMatchObject({ applied: false, rules: [{ messageIds: ["m1"], trashedIds: [] }] })
    expect(requests.slice(2)).toEqual(["GET messages"])

    const live = defineAgent({ extends: labeller, options: { labels: { Receipts: {} }, cleanup, client, dryRun: false, trashEnabled: true } })
    await expect(cleanupLabeller(live, { apply: true })).resolves.toMatchObject({ applied: true, rules: [{ messageIds: ["m1"], trashedIds: ["m1"] }] })
    expect(requests.slice(3)).toEqual(["GET messages", "POST messages/m1/trash"])
  })

  it("moves the matches of each rule to Trash with one request", async () => {
    const writes: unknown[] = []
    const matches: Record<string, string[]> = { Receipts: Array.from({ length: 500 }, (_, index) => `r${index}`), Work: [] }
    const client = async (request: { method: string, path: string, query?: Record<string, unknown>, body?: unknown }) => {
      if (request.method === "GET") return { messages: matches[/label:"([^"]+)"/.exec(String(request.query?.q))![1]!]!.map(id => ({ id })) }
      writes.push([request.path, request.body])
      return {}
    }
    const cleanup = { receipts: { label: "Receipts", olderThan: 30 }, work: { label: "Work", olderThan: 7 } }
    const result = await cleanupLabeller(configured({ cleanup, client, dryRun: false, trashEnabled: true }), { apply: true })
    expect(result.rules.map(rule => rule.messageIds.length)).toEqual([500, 0])
    expect(result.rules.map(rule => rule.trashedIds.length)).toEqual([500, 0])
    expect(result.rules[0]?.trashedIds).toEqual(matches.Receipts)
    expect(writes).toEqual([["messages/batchModify", { ids: matches.Receipts, addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] }]])
  })

  it("stops on a Gmail error other than 404", async () => {
    const requests: string[] = []
    const client = async (request: { method: string, path: string }) => {
      requests.push(`${request.method} ${request.path}`)
      if (request.method === "POST") throw Object.assign(new Error("Too Many Requests"), { status: 429 })
      return { messages: [{ id: "m1" }, { id: "m2" }, { id: "m3" }] }
    }
    const labels = { R1: {}, R2: {}, R3: {}, R4: {}, R5: {}, R6: {} }
    const cleanup = {
      r1: { label: "R1", olderThan: 30 },
      r2: { label: "R2", olderThan: 30 },
      r3: { label: "R3", olderThan: 30 },
      r4: { label: "R4", olderThan: 30 },
      r5: { label: "R5", olderThan: 30 },
      r6: { label: "R6", olderThan: 30 },
    }
    await expect(cleanupLabeller(configured({ cleanup, client, dryRun: false, labels, trashEnabled: true }), { apply: true })).rejects.toMatchObject({ status: 429 })
    expect(requests.filter(request => request === "GET messages")).toHaveLength(6)
    expect(requests.filter(request => request === "POST messages/batchModify").length).toBeLessThanOrEqual(4)
  })

  it("trashes multiple cleanup rules in parallel with bounded concurrency of 4", async () => {
    let active = 0
    let maxActive = 0
    const client = async (request: { method: string, path: string, query?: Record<string, unknown> }) => {
      if (request.method === "GET") {
        const label = /label:"([^"]+)"/.exec(String(request.query?.q))?.[1]
        return { messages: [{ id: `${label}-1` }, { id: `${label}-2` }, { id: `${label}-3` }] }
      }
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 25))
      active -= 1
      return {}
    }
    const labels = { R1: {}, R2: {}, R3: {}, R4: {}, R5: {}, R6: {} }
    const cleanup = {
      r1: { label: "R1", olderThan: 30 },
      r2: { label: "R2", olderThan: 30 },
      r3: { label: "R3", olderThan: 30 },
      r4: { label: "R4", olderThan: 30 },
      r5: { label: "R5", olderThan: 30 },
      r6: { label: "R6", olderThan: 30 },
    }
    const result = await cleanupLabeller(configured({ cleanup, client, dryRun: false, labels, trashEnabled: true }), { apply: true })
    expect(maxActive).toBe(4)
    expect(result.rules.map(rule => rule.rule)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6"])
    expect(result.rules.every(rule => rule.trashedIds.length === 3)).toBe(true)
  })

  it("queries cleanup rules concurrently with a minimal fields projection", async () => {
    let active = 0
    let maxActive = 0
    const queries: unknown[] = []
    const client = async (request: { method: string, path: string, query?: Record<string, unknown> }) => {
      queries.push(request.query)
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 25))
      active--
      const label = /label:"([^"]+)"/.exec(String(request.query?.q))?.[1]
      return { messages: [{ id: `${label}-1` }] }
    }
    const cleanup = { receipts: { label: "Receipts", olderThan: 30 }, work: { label: "Work", olderThan: 7 } }
    const result = await cleanupLabeller(configured({ cleanup, client, dryRun: true }))
    expect(maxActive).toBe(2)
    expect(result.rules.map(rule => rule.rule)).toEqual(["receipts", "work"])
    expect(queries.every(query => (query as Record<string, unknown>).fields === "messages(id)")).toBe(true)
  })

  it("moves one or two matches without a batch", async () => {
    const requests: string[] = []
    const client = async (request: { method: string, path: string }) => {
      requests.push(`${request.method} ${request.path}`)
      return request.path === "messages" ? { messages: [{ id: "m1" }, { id: "m2" }] } : {}
    }
    const cleanup = { receipts: { label: "Receipts", olderThan: 30 } }
    const result = await cleanupLabeller(configured({ cleanup, client, dryRun: false, trashEnabled: true }), { apply: true })
    expect(result.rules[0]?.trashedIds).toEqual(["m1", "m2"])
    expect(requests).toEqual(["GET messages", "POST messages/m1/trash", "POST messages/m2/trash"])
  })

  it("excludes 404 messages from trashedIds during individual trash without a batch", async () => {
    const client = async (request: { method: string, path: string }) => {
      if (request.path === "messages") return { messages: [{ id: "m1" }, { id: "missing" }] }
      if (request.path === "messages/missing/trash") throw Object.assign(new Error("Not Found"), { status: 404 })
      return {}
    }
    const cleanup = { receipts: { label: "Receipts", olderThan: 30 } }
    const result = await cleanupLabeller(configured({ cleanup, client, dryRun: false, trashEnabled: true }), { apply: true })
    expect(result.rules[0]).toMatchObject({ messageIds: ["m1", "missing"], trashedIds: ["m1"] })
  })

  it.each([400, 404])("searches Spam too and moves the messages one by one when Gmail answers %i to the batch", async (status) => {
    const requests: string[] = []
    const queries: unknown[] = []
    const client = async (request: { method: string, path: string, query?: Record<string, unknown> }) => {
      requests.push(`${request.method} ${request.path}`)
      if (request.path === "messages") {
        queries.push(request.query)
        return { messages: [{ id: "m1" }, { id: "gone" }, ...(request.query?.includeSpamTrash === true ? [{ id: "spam" }] : [])] }
      }
      if (request.path === "messages/batchModify") throw Object.assign(new Error("Batch refused"), { status })
      if (request.path === "messages/gone/trash") throw Object.assign(new Error("Not Found"), { status: 404 })
      return {}
    }
    const query = 'label:"Shop/Deals" older_than:14d -is:starred -in:trash'
    const agent = configured({ labels: { "Shop/Deals": {} }, cleanup: { promotions: { label: "Shop/Deals", olderThan: 14 } }, client, dryRun: false, trashEnabled: true })
    await expect(cleanupLabeller(agent, { apply: true })).resolves.toEqual({
      applied: true,
      rules: [{ messageIds: ["m1", "gone", "spam"], query, rule: "promotions", trashedIds: ["m1", "spam"] }],
    })
    expect(queries).toEqual([{ fields: "messages(id)", includeSpamTrash: true, maxResults: 500, q: query }])
    expect(requests).toEqual(["GET messages", "POST messages/batchModify", "POST messages/m1/trash", "POST messages/gone/trash", "POST messages/spam/trash"])
  })

  it.each([
    [{ receipts: { label: "Missing", olderThan: 30 } }, /undeclared label/],
    [{ receipts: { label: "Receipts", olderThan: 0 } }, /positive whole number/],
    [{ receipts: { label: "Receipts", olderThan: 1.5 } }, /positive whole number/],
    [[], /cleanup must be an object/],
  ])("rejects invalid cleanup %j", async (cleanup, error) => {
    const attempt = Promise.resolve().then(() => runAgentWithContext(configured({ cleanup }), { runtime: "unknown", memo: () => undefined, waitUntil: () => {} } as never, { prompt: "test" }))
    await expect(attempt).rejects.toThrow(error)
  })
})
