import { expect, it } from "vitest"
import { AUTH_REVOKE_URL, connectMail, runtimeWith } from "./support/runtime.ts"

it.each(["offline", "unavailable"])("disconnects locally while the provider is %s", async (reason) => {
  const test = await connectMail()
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => {
      if (String(input) !== AUTH_REVOKE_URL) return await test.provider.fetch(input, init)
      if (reason === "offline") throw new TypeError("Offline")
      return new Response(null, { status: 503 })
    },
  })
  await expect(runtime.revoke({ actor: "user:owner", name: "mail" })).rejects.toBeDefined()
  expect(await runtime.status("mail")).toMatchObject({ status: "revoked" })
  expect(await test.store.secrets.read("connection/mail")).toMatchObject({ value: JSON.stringify({ revoked: true }) })
  await expect(runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONNECTED" })
})
