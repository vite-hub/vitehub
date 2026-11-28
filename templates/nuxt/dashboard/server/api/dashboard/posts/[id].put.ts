import { defineEventHandler, getRouterParam, readValidatedBody } from "h3"
import * as v from "valibot"
import content from "../../../content"

const PostSchema = v.object({
  title: v.pipe(v.string(), v.trim(), v.minLength(1)),
  description: v.optional(v.pipe(v.string(), v.trim()), ""),
  date: v.pipe(v.string(), v.isoDate()),
  body: v.string(),
  publish: v.optional(v.boolean(), false),
})

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id")!
  const { body, publish, ...data } = await readValidatedBody(event, PostSchema)
  const post = await content.collection("posts").save(id, { data, body })
  if (publish) await content.publish({ collection: "posts", ids: [id] })
  return { id: post.id, digest: post.digest, published: publish }
})
