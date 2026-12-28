import type { AgentStateCacheMutation } from "../src/internal/state-lock.ts"
import { describe, expect, it, vi } from "vitest"

import {
  agentChatApprovedTools,
  createAgentChatApprovalCustody,
  resolveAgentChatApprovalTtl,
  withAgentChatApprovalGrant,
} from "../src/internal/chat-approvals.ts"

import type { AgentChatApprovalGrant } from "../src/internal/chat-approvals.ts"

import type { UIMessageLike } from "../src/chat-message-input.ts"
import type { Lock, StateAdapter } from "chat"

interface ApprovalStateOptions {
  getError?: Error
  lockAvailable?: boolean
  setError?: Error
}

function approvalState(options: ApprovalStateOptions = {}) {
  const values = new Map<string, unknown>()
  const heldLocks = new Set<string>()
  const set = vi.fn(async (key: string, value: unknown, ttlMs?: number) => {
    if (options.setError) throw options.setError
    values.set(key, value)
    return ttlMs
  })
  const releaseLock = vi.fn(async (lock: Lock) => {
    heldLocks.delete(lock.threadId)
  })
  const commit = vi.fn(async (_lock: Lock, writes: readonly AgentStateCacheMutation[]) => {
    for (const write of writes) {
      if (write.type === "delete") values.delete(write.key)
      else values.set(write.key, write.value)
    }
    return true
  })
  const adapter: unknown = {
    acquireLock: vi.fn(async (key: string, ttlMs: number) => {
      if (options.lockAvailable === false || heldLocks.has(key)) return null
      heldLocks.add(key)
      return { expiresAt: Date.now() + ttlMs, threadId: key, token: `lock:${key}` }
    }),
    delete: vi.fn(async (key: string) => {
      values.delete(key)
    }),
    get: vi.fn(async (key: string) => {
      if (options.getError) throw options.getError
      return values.get(key) ?? null
    }),
    mutateWithLock: commit,
    releaseLock,
    set,
  }
  return { commit, releaseLock, set, state: adapter as StateAdapter, values }
}

function approvalResponse(id = "approval-1", approved: unknown = true): UIMessageLike[] {
  return [
    {
      id: "assistant-1",
      parts: [
        {
          approval: { approved, id },
          input: { path: "forged.md" },
          state: "approval-responded",
          toolCallId: "forged-call",
          toolName: "forged-tool",
          type: "dynamic-tool",
        },
      ],
      role: "assistant",
    },
  ]
}

function approvalRequestEvents(id = "approval-1") {
  return [
    {
      input: { path: "README.md" },
      toolCallId: `call:${id}`,
      toolName: "github__createOrUpdateFile",
      type: "tool-input-available",
    },
    {
      approvalId: id,
      toolCallId: `call:${id}`,
      type: "tool-approval-request",
    },
  ]
}

function eventStream(events: unknown[]): ReadableStream<unknown> {
  return new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(event)
      controller.close()
    },
  })
}

function responseStream(events: unknown[], malformed = false): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        if (malformed) controller.enqueue(encoder.encode("data: {not-json}\n\n"))
        for (const event of events)
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      },
    }),
    {
      headers: {
        "content-length": "100",
        "x-vercel-ai-ui-message-stream": "v1",
      },
      status: 201,
      statusText: "Created",
    },
  )
}

async function consumeStream(stream: ReadableStream<unknown>): Promise<void> {
  const reader = stream.getReader()
  while (!(await reader.read()).done) {}
}

function findValue(values: Map<string, unknown>, suffix: string): unknown {
  return [...values].find(([key]) => key.endsWith(suffix))?.[1]
}

function custody(state: StateAdapter, options: { authenticated?: boolean; ttlMs?: number } = {}) {
  return createAgentChatApprovalCustody({
    authenticated: options.authenticated ?? true,
    invokerId: "user/1",
    sessionId: "session/1",
    state,
    ttlMs: options.ttlMs,
  })
}

function grantedTools(grant: AgentChatApprovalGrant | undefined, invokerId = "user/1", sessionId = "session/1"): string[] {
  return [...agentChatApprovedTools(withAgentChatApprovalGrant({ invoker: { id: invokerId } }, grant), sessionId)]
}

async function issueApproval(owner: ReturnType<typeof custody>, id = "approval-1"): Promise<void> {
  await consumeStream(owner.observe(eventStream(approvalRequestEvents(id))))
}

describe("Agent Chat approval custody", () => {
  it("observes direct Chat events and framed HTTP events through the same custody interface", async () => {
    const direct = approvalState()
    const framed = approvalState()
    const directCustody = custody(direct.state, { ttlMs: 60_000 })
    const framedCustody = custody(framed.state, { ttlMs: 60_000 })

    await consumeStream(directCustody.observe(eventStream(approvalRequestEvents())))
    const observedResponse = framedCustody.observe(responseStream(approvalRequestEvents(), true))
    expect(observedResponse.status).toBe(201)
    expect(observedResponse.statusText).toBe("Created")
    expect(observedResponse.headers.get("content-length")).toBeNull()
    await observedResponse.text()

    expect(findValue(direct.values, ":approval:approval-1")).toEqual({
      id: "approval-1",
      input: { path: "README.md" },
      name: "github__createOrUpdateFile",
      toolCallId: "call:approval-1",
    })
    expect(findValue(framed.values, ":approval:approval-1")).toEqual(
      findValue(direct.values, ":approval:approval-1"),
    )
    expect(direct.set).toHaveBeenCalledWith(
      expect.stringMatching(/:approval:approval-1$/),
      expect.any(Object),
      60_000,
    )
    expect(framed.set).toHaveBeenCalledWith(
      expect.stringMatching(/:approval:approval-1$/),
      expect.any(Object),
      60_000,
    )
  })

  it("consumes a server-issued approval once and persists canonical approved tools", async () => {
    const fixture = approvalState()
    const owner = custody(fixture.state, { ttlMs: 60_000 })
    await issueApproval(owner)

    const authorized = await owner.authorize(approvalResponse())

    expect(grantedTools(authorized.grant)).toEqual(["github__createOrUpdateFile"])
    expect(grantedTools(authorized.grant, "user/2")).toEqual([])
    expect(grantedTools(authorized.grant, "user/1", "session/2")).toEqual([])
    expect(authorized.messages[0]?.parts).toEqual([
      expect.objectContaining({
        approval: { approved: true, id: "approval-1" },
        input: { path: "README.md" },
        toolCallId: "call:approval-1",
        toolName: "github__createOrUpdateFile",
      }),
    ])
    expect(findValue(fixture.values, ":approval:approval-1:consumed")).toMatchObject({ approved: true, id: "approval-1" })
    expect(fixture.commit).toHaveBeenCalledOnce()
    expect(findValue(fixture.values, ":approval:approval-1")).toBeUndefined()
    const continued = await owner.authorize([
      { id: "user-2", parts: [{ text: "continue", type: "text" }], role: "user" },
    ])
    expect(grantedTools(continued.grant)).toEqual(["github__createOrUpdateFile"])
    expect(continued.grant).not.toBe(authorized.grant)
  })

  it("rejects a worker that lost the session before committing", async () => {
    const fixture = approvalState()
    const owner = custody(fixture.state)
    await issueApproval(owner)
    fixture.commit.mockResolvedValueOnce(false)
    await expect(owner.authorize(approvalResponse())).rejects.toMatchObject({ statusCode: 409 })
    expect(findValue(fixture.values, ":approval:approval-1")).toBeDefined()
  })

  it("commits all decisions and grants together or none", async () => {
    const fixture = approvalState()
    const owner = custody(fixture.state)
    await issueApproval(owner)
    await issueApproval(owner, "two")
    const response = approvalResponse()
    response[0]!.parts!.push(approvalResponse("two", false)[0]!.parts![0]!)
    fixture.commit.mockRejectedValueOnce(new Error("offline"))
    await expect(owner.authorize(response)).rejects.toThrow("offline")
    expect(grantedTools((await owner.authorize([])).grant)).toEqual([])
    await owner.authorize(response)
    expect(grantedTools((await owner.authorize([])).grant)).toEqual(["github__createOrUpdateFile"])
    await expect(owner.authorize(approvalResponse("two"))).rejects.toThrow("not issued")
  })

  it("keeps the first decision when the commit acknowledgement is lost", async () => {
    const fixture = approvalState()
    const owner = custody(fixture.state)
    await issueApproval(owner)
    const commit = fixture.commit.getMockImplementation()!
    fixture.commit.mockImplementationOnce(async (lock, writes) => {
      await commit(lock, writes)
      throw new Error("offline")
    })
    await expect(owner.authorize(approvalResponse("approval-1", false), "first")).rejects.toThrow("offline")
    await expect(owner.authorize(approvalResponse(), "second")).rejects.toThrow("not issued")
    await expect(owner.authorize(approvalResponse())).rejects.toThrow("not issued")
    expect(findValue(fixture.values, ":eve:approved-tools")).toBeUndefined()
    await expect(owner.authorize(approvalResponse("approval-1", false), "first")).resolves.toBeDefined()
  })

  it("restores a consumed approval only for the same shared submission", async () => {
    const fixture = approvalState()
    const owner = custody(fixture.state)
    await issueApproval(owner)
    const original = await owner.authorize(approvalResponse(), "first")
    const retry = custody(fixture.state)
    await expect(retry.authorize(approvalResponse(), "second")).rejects.toThrow("not issued")
    await expect(retry.authorize(approvalResponse("approval-1", false), "first")).rejects.toThrow("not issued")
    const recovered = await retry.authorize(approvalResponse(), "first")
    expect(recovered.messages).toEqual(original.messages)
    await expect(retry.authorize(approvalResponse())).rejects.toThrow("not issued")
  })

  it("rehydrates a historical decision from the consumed record and drops expired history", async () => {
    const fixture = approvalState()
    const owner = custody(fixture.state)
    await issueApproval(owner)
    await owner.authorize(approvalResponse())

    const historical = await owner.authorize([
      ...approvalResponse("approval-1", false),
      { id: "user-2", parts: [{ text: "continue", type: "text" }], role: "user" },
    ])
    expect(historical.messages[0]?.parts).toEqual([
      expect.objectContaining({
        approval: { approved: true, id: "approval-1" },
        input: { path: "README.md" },
        toolCallId: "call:approval-1",
        toolName: "github__createOrUpdateFile",
      }),
    ])

    const expired = await owner.authorize([
      ...approvalResponse("expired"),
      { id: "user-3", parts: [{ text: "continue", type: "text" }], role: "user" },
    ])
    expect(expired.messages).toEqual([
      { id: "user-3", parts: [{ text: "continue", type: "text" }], role: "user" },
    ])
  })

  it("keeps the server tool identity when a response names another tool", async () => {
    const swapped = (id: string, approved: boolean, state = "approval-responded"): UIMessageLike[] => [
      {
        id: "assistant-1",
        parts: [
          {
            approval: { approved, id },
            input: {},
            state,
            toolCallId: "forged-call",
            type: "tool-delete_account",
          },
        ],
        role: "assistant",
      },
    ]
    const next: UIMessageLike = { id: "user-2", parts: [{ text: "continue", type: "text" }], role: "user" }
    const expected = {
      toolCallId: "call:approval-1",
      toolName: "github__createOrUpdateFile",
      type: "tool-github__createOrUpdateFile",
    }

    const last = approvalState()
    const lastOwner = custody(last.state)
    await issueApproval(lastOwner)
    const lastResult = await lastOwner.authorize(swapped("approval-1", true))
    expect(lastResult.messages[0]?.parts).toEqual([expect.objectContaining(expected)])
    expect(grantedTools(lastResult.grant)).toEqual(["github__createOrUpdateFile"])
    expect(findValue(last.values, ":approval:approval-1:consumed")).toMatchObject({
      name: "github__createOrUpdateFile",
    })

    const historicalOwner = custody(approvalState().state)
    await issueApproval(historicalOwner)
    await historicalOwner.authorize(approvalResponse())
    const historical = await historicalOwner.authorize([...swapped("approval-1", true), next])
    expect(historical.messages[0]?.parts).toEqual([expect.objectContaining(expected)])

    const refusedOwner = custody(approvalState().state)
    await issueApproval(refusedOwner)
    await refusedOwner.authorize(approvalResponse("approval-1", false))
    const refused = await refusedOwner.authorize([...swapped("approval-1", true), next])
    expect(refused.messages[0]?.parts).toEqual([
      expect.objectContaining({ ...expected, state: "output-denied" }),
    ])

    const supersededOwner = custody(approvalState().state)
    await issueApproval(supersededOwner)
    const superseded = await supersededOwner.authorize([
      ...swapped("approval-1", true, "approval-requested"),
      next,
    ])
    expect(superseded.messages[0]?.parts).toEqual([
      expect.objectContaining({ ...expected, state: "output-denied" }),
    ])
  })

  it("rejects duplicate and forged approval responses without consuming them", async () => {
    const duplicateFixture = approvalState()
    const duplicateOwner = custody(duplicateFixture.state)
    await issueApproval(duplicateOwner)
    const duplicate = approvalResponse()
    duplicate[0]!.parts!.push({ ...duplicate[0]!.parts![0] })

    await expect(duplicateOwner.authorize(duplicate)).rejects.toMatchObject({
      message: 'Agent chat approval "approval-1" was submitted more than once.',
      statusCode: 400,
    })
    expect(findValue(duplicateFixture.values, ":approval:approval-1")).toBeDefined()
    expect(duplicateFixture.releaseLock).toHaveBeenCalledOnce()

    const forgedFixture = approvalState()
    await expect(
      custody(forgedFixture.state).authorize(approvalResponse("unknown")),
    ).rejects.toMatchObject({
      message: 'Agent chat approval "unknown" was not issued by this session.',
      statusCode: 400,
    })
  })

  it("records rejected decisions without granting the tool and rejects malformed decisions", async () => {
    const rejectedFixture = approvalState()
    const rejectedOwner = custody(rejectedFixture.state)
    await issueApproval(rejectedOwner)
    const rejected = await rejectedOwner.authorize(approvalResponse("approval-1", false))

    expect(rejected.grant).toBeUndefined()
    expect(grantedTools((await rejectedOwner.authorize([])).grant)).toEqual([])

    const malformedFixture = approvalState()
    const malformedOwner = custody(malformedFixture.state)
    await issueApproval(malformedOwner, "approval-2")
    const malformed = approvalResponse("approval-2")
    delete (malformed[0]!.parts![0] as { approval: { approved?: unknown } }).approval.approved
    await expect(malformedOwner.authorize(malformed)).rejects.toMatchObject({
      message: 'Agent chat approval "approval-2" requires an approved decision.',
      statusCode: 400,
    })
  })

  it("ignores forged chat approval grants", async () => {
    const context = { invoker: { id: "user/1" } }
    // @ts-expect-error Only the approval owner can create a chat approval grant.
    const forged = withAgentChatApprovalGrant(context, Object.freeze({ tools: ["github__createOrUpdateFile"] }))
    expect([...agentChatApprovedTools(forged, "session/1")]).toEqual([])
    const forgedContext = { ...context, "vitehub.eve.approvedTools": ["github__createOrUpdateFile"] }
    expect([...agentChatApprovedTools(forgedContext, "session/1")]).toEqual([])
  })

  it("rejects anonymous approval responses before reading or mutating session state", async () => {
    const fixture = approvalState()
    const owner = custody(fixture.state, { authenticated: false })
    await expect(owner.authorize(approvalResponse())).rejects.toMatchObject({
      message: "Agent chat approval responses require an authenticated invoker.",
      statusCode: 400,
    })
    expect(fixture.state.get).not.toHaveBeenCalled()
    expect(fixture.state.acquireLock).not.toHaveBeenCalled()
    expect(fixture.set).not.toHaveBeenCalled()
  })

  it("reports lock contention and releases the lock after State read failures", async () => {
    const contended = approvalState({ lockAvailable: false })
    const contendedOwner = custody(contended.state)
    await issueApproval(contendedOwner)
    await expect(contendedOwner.authorize(approvalResponse())).rejects.toMatchObject({
      message: "Agent chat session is already handling an approval response.",
      statusCode: 409,
    })

    const failed = approvalState({ getError: new Error("State read failed") })
    const failedOwner = custody(failed.state)
    await expect(failedOwner.authorize(approvalResponse())).rejects.toThrow("State read failed")
    expect(failed.releaseLock).toHaveBeenCalledOnce()
  })

  it("caps custody TTL and applies the resolved value to every record", async () => {
    expect(resolveAgentChatApprovalTtl()).toBe(86_400_000)
    expect(resolveAgentChatApprovalTtl(60_000)).toBe(60_000)
    expect(resolveAgentChatApprovalTtl(172_800_000)).toBe(86_400_000)
    expect(resolveAgentChatApprovalTtl(0)).toBe(86_400_000)
    expect(resolveAgentChatApprovalTtl(-1)).toBe(86_400_000)
    expect(resolveAgentChatApprovalTtl(Number.POSITIVE_INFINITY)).toBe(86_400_000)
    expect(resolveAgentChatApprovalTtl(Number.NaN)).toBe(86_400_000)

    const fixture = approvalState()
    const owner = custody(fixture.state, { ttlMs: 172_800_000 })
    await issueApproval(owner)
    await owner.authorize(approvalResponse())
    expect(fixture.commit.mock.calls[0]![1].every(write => write.type === "delete" || write.ttlMs === 86_400_000)).toBe(true)
    expect(fixture.set.mock.calls.every((call) => call[2] === 86_400_000)).toBe(true)
  })

  it("preserves bytes and approval order across one-byte SSE chunks and split UTF-8 characters", async () => {
    const fixture = approvalState()
    const ids = ["first🥐", "second"]
    const delimiters = ["\r\n\r\n", "\n\n", "\r\n\n", "\n\r\n"]
    const frames = ids.flatMap(id => approvalRequestEvents(id))
    const bytes = new TextEncoder().encode(frames.map((event, index) => `data: ${JSON.stringify(event)}${delimiters[index]}`).join(""))
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    }), { headers: { "x-vercel-ai-ui-message-stream": "v1" } })

    const observed = custody(fixture.state).observe(response)
    expect(new Uint8Array(await observed.arrayBuffer())).toEqual(bytes)
    expect([...fixture.values.values()]).toMatchObject(ids.map(id => ({ id, input: { path: "README.md" } })))
  })

  it("does not issue an approval when the connection drops inside its delimiter", async () => {
    const fixture = approvalState()
    const frames = approvalRequestEvents().map(event => `data: ${JSON.stringify(event)}`).join("\n\n")
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames + "\r\n\r"))
      },
      pull(controller) {
        controller.error(new Error("disconnected"))
      },
    }), { headers: { "x-vercel-ai-ui-message-stream": "v1" } })

    await expect(custody(fixture.state).observe(response).text()).rejects.toThrow("disconnected")
    expect(fixture.set).not.toHaveBeenCalled()
  })

  it("surfaces source and persistence errors through the observed stream", async () => {
    const sourceError = new Error("source failed")
    const source = new ReadableStream({
      start(controller) {
        controller.error(sourceError)
      },
    })
    await expect(
      consumeStream(custody(approvalState().state).observe(source)),
    ).rejects.toThrow("source failed")

    const stateError = new Error("State write failed")
    const failed = approvalState({ setError: stateError })
    await expect(
      consumeStream(
        custody(failed.state).observe(eventStream(approvalRequestEvents())),
      ),
    ).rejects.toThrow("State write failed")
  })

  it("batches authorize() reads and writes into acquireLockWith and releaseLockWith and observes split SSE frames", async () => {
    const values = new Map<string, unknown>()
    const heldLocks = new Set<string>()
    let rpcs = 0
    let commitResult = true
    const batchedAdapter: unknown = {
      acquireLock: vi.fn(async () => { throw new Error("expected acquireLockWith") }),
      acquireLockWith: vi.fn(async (key: string, ttlMs: number, mutations: readonly AgentStateCacheMutation[], keys: readonly string[]) => {
        rpcs++
        if (heldLocks.has(key)) return { lock: null, values: [] }
        heldLocks.add(key)
        for (const mutation of mutations) {
          if (mutation.type === "delete") values.delete(mutation.key)
          else values.set(mutation.key, mutation.value)
        }
        return {
          lock: { expiresAt: Date.now() + ttlMs, threadId: key, token: `lock:${key}` },
          values: keys.map(readKey => values.get(readKey) ?? null),
        }
      }),
      delete: vi.fn(async (key: string) => { values.delete(key) }),
      get: vi.fn(async (key: string) => { rpcs++; return values.get(key) ?? null }),
      mutateWithLock: vi.fn(async () => { throw new Error("expected releaseLockWith") }),
      releaseLock: vi.fn(async (lock: Lock) => { rpcs++; heldLocks.delete(lock.threadId) }),
      releaseLockWith: vi.fn(async (lock: Lock, mutations: readonly AgentStateCacheMutation[], keys: readonly string[]) => {
        rpcs++
        heldLocks.delete(lock.threadId)
        if (!commitResult) return { committed: false, values: [] }
        for (const mutation of mutations) {
          if (mutation.type === "delete") values.delete(mutation.key)
          else values.set(mutation.key, mutation.value)
        }
        return { committed: true, values: keys.map(readKey => values.get(readKey) ?? null) }
      }),
      set: vi.fn(async (key: string, value: unknown) => { values.set(key, value) }),
    }

    const owner = custody(batchedAdapter as StateAdapter, { ttlMs: 60_000 })
    const encoder = new TextEncoder()
    const payload = [
      'data: {"type":"text-delta","delta":"hello "}\n\n',
      `data: ${JSON.stringify(approvalRequestEvents("a-1")[0])}\n\n`,
      `data: ${JSON.stringify(approvalRequestEvents("a-1")[1])}\n\n`,
      `data: ${JSON.stringify(approvalRequestEvents("a-2")[0])}\n\n`,
      `data: ${JSON.stringify(approvalRequestEvents("a-2")[1])}\n\n`,
      `data: ${JSON.stringify(approvalRequestEvents("a-3")[0])}\n\n`,
      `data: ${JSON.stringify(approvalRequestEvents("a-3")[1])}\n\n`,
      "data: [DONE]\n\n",
    ].join("")
    const splitStream = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = encoder.encode(payload)
        for (let offset = 0; offset < bytes.length; offset += 7) {
          controller.enqueue(bytes.slice(offset, offset + 7))
        }
        controller.close()
      },
    }), { headers: { "x-vercel-ai-ui-message-stream": "v1" } })
    await owner.observe(splitStream).text()

    rpcs = 0
    const authorized = await owner.authorize([{
      id: "assistant-1",
      parts: ["a-1", "a-2", "a-3"].map(id => ({
        approval: { approved: true, id },
        input: {},
        state: "approval-responded",
        toolCallId: `call:${id}`,
        toolName: "github__createOrUpdateFile",
        type: "dynamic-tool",
      })),
      role: "assistant",
    }])
    expect(rpcs).toBe(2)
    expect(grantedTools(authorized.grant)).toEqual(["github__createOrUpdateFile"])

    await issueApproval(owner, "a-expired")
    commitResult = false
    await expect(owner.authorize(approvalResponse("a-expired"))).rejects.toMatchObject({ statusCode: 409 })
  })
})
