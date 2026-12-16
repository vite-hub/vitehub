import { defineComments } from "vite-hub/comments"
import { localConsoleUser } from "vite-hub/console/server"
import { formatContentField } from "vite-hub/content"
import publication from "./content"
import { draftHeadline } from "./lib/headline"

export const comments = defineComments({
  identify({ event, consoleUser }) {
    if (import.meta.dev) return localConsoleUser(event, "comments", "content:edit")
    return consoleUser && { ...consoleUser }
  },
  authorize: ({ user }) => Boolean(user && !user.guest),
  async onComment({ thread, message }) {
    if (!import.meta.dev || message.author.id !== "local" || message.actor) return
    const { anchor, subject } = thread
    if (subject.kind !== "page" || anchor.kind !== "element" || !anchor.field) return
    const title = /^title:\s*(.+)$/i.exec(message.body.trim())?.[1]?.trim()
    if (!title) return
    const post = await publication.resolve(subject.id)
    if (post?.collection !== "posts" || anchor.field !== formatContentField({ collection: "posts", id: post.id, field: "title" })) return

    let body = "Draft saved. Review it in Console before publishing."
    try {
      await draftHeadline(post.id, title)
    }
    catch {
      body = "I could not save the draft. Check the latest title in Console and try again."
    }
    const [error] = await comments.reply(thread.id, { author: { id: "headline", name: "Headline Agent" }, body })
    if (error) throw error
  },
})
