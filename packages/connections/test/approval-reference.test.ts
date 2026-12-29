import { expect, it } from "vitest"

import { isConnectionError } from "../src/errors.ts"
import { connectMail } from "./support/runtime.ts"
import { mailConnection } from "./helpers.ts"

it("gives the caller the id of the request that waits for approval", async () => {
  const { runtime } = await connectMail(mailConnection({ server: { approve: true, write: ["mail.messages.modify"] } }))
  const error: unknown = await runtime.client("mail", {}).call("mail.messages.modify", { id: "m1", userId: "me" }).catch((failure: unknown) => failure)
  if (!isConnectionError(error, ["CONNECTIONS_APPROVAL_REQUIRED"])) throw error
  const { approval } = await runtime.approve({ actor: "user:owner", id: error.data!.approval })
  expect(approval).toMatchObject({ action: "mail.messages.modify", status: "executed" })
})
