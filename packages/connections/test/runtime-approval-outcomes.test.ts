import { expect, it } from "vitest"
import { agentEnvAccess } from "../../env/test/agent-access.ts"

import { mailConnection } from "./helpers.ts"
import { createTestHandler, postAction } from "./support/http.ts"
import { connectMail, MAIL_MODIFY_URL, runtimeWith } from "./support/runtime.ts"

it.each([
  { kind: "method", stage: "network" },
  { kind: "fetch", stage: "network" },
  { kind: "method", stage: "malformed" },
  { kind: "method", stage: "audit" },
  { kind: "fetch", stage: "audit" },
  { kind: "method", stage: "approval state" },
  { kind: "fetch", stage: "approval state" },
  { kind: "method", stage: "server error" },
  { kind: "method", stage: "redirect rate limit" },
  { kind: "fetch", stage: "redirect rate limit" },
  { kind: "fetch", stage: "unfollowed redirect" },
])("records an uncertain approved $kind write after $stage failure", async ({ kind, stage }) => {
  const definition = mailConnection({ "agent:writer": { read: true, write: ["mail.messages.modify", "fetch"] } })
  definition.provider = { ...definition.provider, requests: { retry: { attempts: 2, delay: "0ms", methods: ["POST"] } } }
  const test = await connectMail(definition)
  const client = test.runtime.client("mail", { access: agentEnvAccess({ name: "writer" }) })
  await expect(kind === "method"
    ? client.call("mail.messages.modify", { id: "m1", userId: "me" })
    : client.fetch(MAIL_MODIFY_URL, { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const id = (await test.runtime.approvals({ status: "pending" })).approvals[0]!.id
  let effects = 0
  const runtime = runtimeWith(test, {
    definition,
    fetch: async (input, init) => {
      if (String(input).endsWith("/result")) return new Response(null, { status: 429 })
      const response = await test.provider.fetch(input, init)
      if (String(input).endsWith("/modify")) {
        effects++
        if (stage === "redirect rate limit") return Response.redirect("https://mail.example.com/result", 303)
        if (stage === "unfollowed redirect") return Response.redirect("https://mail.example.com/result", 307)
        if (stage === "network") throw new TypeError("Provider response lost")
        if (stage === "malformed") return new Response("truncated successful response", { status: 200 })
        if (stage === "server error") return Response.json({ error: { message: "Provider failed after applying the write" } }, { status: 500 })
      }
      return response
    },
  })
  if (stage === "audit") {
    const append = test.store.access.append
    test.store.access.append = async event => {
      if (event.action === "use" && event.outcome === "succeeded") throw new Error("Audit persistence unavailable")
      await append(event)
    }
  }
  if (stage === "approval state") {
    const transition = test.store.approvals.transition
    test.store.approvals.transition = async (...args) => {
      if (args[2] === "executed") throw new Error("Approval persistence unavailable")
      return await transition(...args)
    }
  }
  if (kind === "fetch" && stage === "network") {
    const { handler } = createTestHandler({ actor: () => "user:owner", runtime: () => runtime })
    const response = await handler.fetch(postAction({ action: "approve", id }, { origin: "http://localhost" }))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: "CONNECTIONS_EXECUTION_UNKNOWN", message: expect.stringContaining(`Approval: ${id}.`) } })
  }
  else await expect(runtime.approve({ actor: "user:owner", id })).rejects.toMatchObject({ code: "CONNECTIONS_EXECUTION_UNKNOWN", why: expect.stringContaining(`Approval: ${id}.`) })
  expect(effects).toBe(1)
  expect(await test.store.approvals.get(id)).toMatchObject({ error: "CONNECTIONS_EXECUTION_UNKNOWN", status: "failed" })
  await expect(runtime.approve({ actor: "user:owner", id })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_REQUEST" })
  expect(effects).toBe(1)
})

it("preserves a confirmed provider rejection when an approved write returns HTTP 400", async () => {
  const test = await connectMail(mailConnection({ "agent:writer": { read: true, write: ["mail.messages.modify"] } }))
  await expect(test.runtime.client("mail", { access: agentEnvAccess({ name: "writer" }) }).call("mail.messages.modify", { id: "m1", userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const id = (await test.runtime.approvals({ status: "pending" })).approvals[0]!.id
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => String(input).endsWith("/modify") ? Response.json({ error: { message: "Invalid label" } }, { status: 400 }) : await test.provider.fetch(input, init),
  })
  await expect(runtime.approve({ actor: "user:owner", id })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
  expect(await test.store.approvals.get(id)).toMatchObject({ error: "CONNECTIONS_PROVIDER_FAILED", status: "failed" })
})
