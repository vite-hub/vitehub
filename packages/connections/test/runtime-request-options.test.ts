import { expect, it, vi } from "vitest"
import { agentEnvAccess } from "../../env/test/agent-access.ts"

import { isConnectionError } from "../src/errors.ts"
import { approvalIdOf, createTestRuntime, mailConnection } from "./helpers.ts"
import { connectMail, connectWith, MAIL_LABELS_URL, MAIL_MODIFY_URL, MAIL_REDIRECT_URI, runtimeWith } from "./support/runtime.ts"

it.each(["manual", "error"] as const)("preserves fetch redirect %s through approval replay", async (redirect) => {
  const definition = mailConnection({ "agent:labeller": { read: true, write: ["fetch"] } })
  const test = createTestRuntime(definition)
  const fetch = vi.fn(test.provider.fetch)
  const runtime = runtimeWith(test, { definition, fetch })
  await connectWith(test, runtime)
  const client = runtime.client("mail", { access: agentEnvAccess({ name: "labeller" }) })
  await client.fetch(MAIL_LABELS_URL, { redirect })
  expect(fetch.mock.calls.at(-1)?.[1]?.redirect).toBe(redirect)
  const error: unknown = await client.fetch(MAIL_MODIFY_URL, { body: "{}", method: "POST", redirect }).catch(error => error)
  expect(isConnectionError(error)).toBe(true)
  expect(isConnectionError(error)).toBe(true)
  await runtime.approve({ actor: "user:owner", id: approvalIdOf(error) })
  expect(fetch.mock.calls.at(-1)?.[1]?.redirect).toBe(redirect)
})

it("returns a conditional fetch's 304 response with redirect: error", async () => {
  const definition = mailConnection({ "agent:labeller": { read: true } })
  const test = createTestRuntime(definition)
  const fetch = vi.fn(test.provider.fetch)
  const runtime = runtimeWith(test, { definition, fetch })
  await connectWith(test, runtime)
  fetch.mockResolvedValueOnce(new Response(null, { status: 304 }))
  const response = await runtime.client("mail", { access: agentEnvAccess({ name: "labeller" }) }).fetch(MAIL_LABELS_URL, {
    headers: { "if-none-match": '"labels-v1"' },
    redirect: "error",
  })
  expect(response.status).toBe(304)
  expect(fetch.mock.calls.at(-1)?.[1]?.redirect).toBe("error")
})

it.each([301, 302, 303, 307, 308, 304])("handles a runtime-owned token response with status %s", async (status) => {
  const test = createTestRuntime()
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status, headers: { location: "https://other.example/token" } }))
  const runtime = runtimeWith(test, { fetch })
  const connected = connectWith(test, runtime)
  if (status === 304) await expect(connected).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
  else await expect(connected).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED", message: expect.stringContaining("The provider answered with a redirect") })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("manual")
})

it("keeps OAuth state, PKCE, client, redirect, and scopes authoritative over provider extras", async () => {
  const definition = mailConnection()
  const test = createTestRuntime({
    ...definition,
    provider: {
      ...definition.provider,
      authorizationParams: {
        access_type: "offline",
        client_id: "wrong-client",
        code_challenge: "wrong-challenge",
        code_challenge_method: "plain",
        redirect_uri: "https://wrong.example/callback",
        response_type: "token",
        scope: "wrong.scope",
        state: "wrong-state",
      },
    },
  })
  const { state, url } = await test.runtime.authorize({ actor: "user:owner", name: "mail", redirectUri: MAIL_REDIRECT_URI })
  const params = new URL(url).searchParams
  expect(params.get("state")).toBe(state)
  expect(params.get("client_id")).toBe("client-id")
  expect(params.get("code_challenge")).not.toBe("wrong-challenge")
  expect(params.get("code_challenge_method")).toBe("S256")
  expect(params.get("redirect_uri")).toBe(MAIL_REDIRECT_URI)
  expect(params.get("response_type")).toBe("code")
  expect(params.get("scope")).toBe("openid mail.modify")
  expect(params.get("access_type")).toBe("offline")
})

it.each([undefined, true, false])("requires immediate fetch permission without durable approval: %s", async (approve) => {
  const test = await connectMail(mailConnection({ "agent:labeller": { read: true, write: ["fetch"], approve } }))
  const client = test.runtime.client("mail", { access: agentEnvAccess({ name: "labeller" }), rejectApprovals: true })
  const request = () => client.fetch(MAIL_MODIFY_URL, { body: "{}", method: "POST" })
  if (approve === false) {
    expect((await request()).status).toBe(200)
  }
  else {
    const calls = test.provider.calls.length
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(request()).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
    }
    expect(test.provider.calls).toHaveLength(calls)
    expect(await test.runtime.activity({ name: "mail" })).toContainEqual(expect.objectContaining({ operation: "fetch", outcome: "denied" }))
  }
  expect((await test.runtime.approvals({ status: "pending" })).approvals).toEqual([])
})
