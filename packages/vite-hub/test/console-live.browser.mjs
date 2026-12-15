import assert from "node:assert/strict"
import { test } from "node:test"
import { capture } from "./console-content-fixture.mjs"
import { checkLive, liveApp, liveSessions, rpc } from "./console-live-fixture.mjs"

test("Console shares one draft and keeps it off the public page until publication", { timeout: 240_000 }, async t => {
  await using cleanup = new AsyncDisposableStack()
  const origin = await liveApp(cleanup)
  const sessions = await liveSessions(cleanup, origin)
  const { editor, publisher, viewer } = sessions

  const question = { anchor: { kind: "page" }, body: "Which hour?", subject: { id: "/hello", kind: "page" } }
  assert.equal((await rpc(viewer, origin, "comments.create", question)).status, 403)
  const thread = (await rpc(editor, origin, "comments.create", question)).value
  assert.equal(thread.author.id, "editor")
  await publisher.goto("/_vitehub/console/comments?thread=" + thread.id)
  const panel = publisher.locator('[data-slot="comment-thread"]')
  await panel.getByRole("textbox", { name: "Reply" }).fill("At noon.")
  await panel.getByRole("button", { name: "Reply" }).click()
  await panel.getByText("At noon.", { exact: true }).waitFor()
  await panel.getByRole("button", { name: "Resolve", exact: true }).click()
  await panel.getByRole("button", { name: "Reopen", exact: true }).waitFor()
  const resolved = (await rpc(editor, origin, "comments.get", { threadId: thread.id })).value
  assert.equal(resolved.status, "resolved")
  assert.equal(resolved.messages.at(-1).body, "At noon.")
  await capture(publisher, "cms-live-comments")

  await checkLive(t, sessions, origin)

  const file = { name: "trail.txt", mimeType: "text/plain", buffer: Buffer.from("Short trail") }
  const files = [{ filename: file.name, contentType: file.mimeType, data: file.buffer.toString("base64") }]
  assert.equal((await rpc(viewer, origin, "media.upload", { section: "content", files })).status, 403)
  await publisher.getByText("Media", { exact: true }).first().click()
  const choosing = publisher.waitForEvent("filechooser")
  await publisher.getByRole("button", { name: "Upload", exact: true }).click()
  await (await choosing).setFiles(file)
  await publisher.getByText("1 file uploaded", { exact: true }).waitFor()
  await publisher.reload()
  await publisher.getByText(file.name, { exact: true }).waitFor()
  await capture(publisher, "cms-live-media")
  const media = await rpc(viewer, origin, "media.action", { section: "content", action: "get", body: { pathname: file.name } })
  assert.equal(media.value.size, file.buffer.byteLength)
  assert.deepEqual(sessions.errors, [])
})
