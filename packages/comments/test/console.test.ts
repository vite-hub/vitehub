import { afterEach, describe, expect, it } from "vitest"

import { renderComment } from "../src/forge/render.ts"
import { commentThreadSummary, describeCommentThread } from "../src/thread-text.ts"
import { readCommentsConsoleRecords } from "../src/runtime/console.ts"
import { ada, anchor, createComments, grace } from "./harness.ts"

const runtimeKey = Symbol.for("vitehub.comments.installed")

afterEach(() => {
  Reflect.deleteProperty(globalThis, runtimeKey)
})

describe("readCommentsConsoleRecords", () => {
  it("credits each writer and resolver without exposing session links in text", async () => {
    const comments = await createComments()
    Reflect.set(globalThis, runtimeKey, comments)
    const actor = { id: "agent-a", name: "Codex", url: "https://example.org/private" }
    const [, thread] = await comments.create({ page: "/", body: "Review", author: ada, actor })
    const [, reply] = await comments.reply(thread!.id, { body: "Ready", author: ada, actor: { id: "Claude" } })
    const [, resolved] = await comments.resolve(thread!.id, { by: grace, actor })
    expect(commentThreadSummary(resolved!).author).toBe("Codex (Ada)")
    const text = describeCommentThread(resolved!)
    expect(text).toContain("Codex (Ada),")
    expect(text).toContain("Claude (Ada),")
    expect(text).toContain("Resolved by Codex (Grace)")
    expect(text).not.toContain("private")
    expect(renderComment(resolved!, reply!, "author")).toContain("**Claude (Ada)**")
    expect(renderComment(resolved!, resolved!.messages[0]!, "app")).toContain("**Codex (Ada)**")
    const [record] = await readCommentsConsoleRecords()
    expect(record?.cells.author).toBe("Codex (Ada)")
    expect(record?.activity?.map(item => item.author)).toEqual(["Codex (Ada)", "Claude (Ada)"])
    expect(record?.fields).toContainEqual({ label: "Resolved by", value: "Codex (Grace)" })
    expect(JSON.stringify(record)).not.toContain("private")
  })

  it("lists open threads first, with a link to the thread and its comments as activity", async () => {
    const comments = await createComments()
    Reflect.set(globalThis, runtimeKey, comments)
    const [, open] = await comments.create({ page: "/pricing", anchor, body: "Typo here", author: ada })
    await comments.reply(open!.id, { body: "Fixed", author: grace })
    const [, resolved] = await comments.create({ page: "/", anchor, body: "Done already", author: ada })
    await comments.resolve(resolved!.id, { by: grace })

    const records = await readCommentsConsoleRecords()

    expect(records.map(record => record.cells.status)).toEqual(["Open", "Resolved"])
    expect(records[0]).toMatchObject({
      cells: { comment: "Typo here", page: "`/pricing`", author: "Ada", replies: "1" },
      link: { href: `/pricing?comment=${open!.n}`, label: "Open on page" },
      activity: [{ author: "Ada", text: "Typo here" }, { author: "Grace", text: "Fixed" }],
    })
    expect(Date.parse(records[0]!.cells.updated!)).not.toBeNaN()
  })
})
