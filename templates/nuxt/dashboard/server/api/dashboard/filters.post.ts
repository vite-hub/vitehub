import { defineEventHandler, HTTPError, readValidatedBody } from "h3"
import * as v from "valibot"
import { inboxFilters } from "../../utils/inbox-filters"

export default defineEventHandler(async (event) => {
  const { text } = await readValidatedBody(event, v.object({ text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(300)) }))
  const [error, selection] = await inboxFilters.resolve(text, { context: { text } })
  if (error) throw new HTTPError({ status: 422, message: error.message })
  return selection
})
