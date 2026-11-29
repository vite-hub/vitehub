import { defineEventHandler, getValidatedRouterParams, HTTPError, readValidatedBody } from "h3"
import * as v from "valibot"
import content from "../../../content"

const PostSchema = v.object({
  title: v.pipe(v.string(), v.trim(), v.minLength(1)),
  description: v.optional(v.pipe(v.string(), v.trim()), ""),
  date: v.pipe(v.string(), v.isoDate()),
  body: v.string(),
  ifDigest: v.nullable(v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/))),
  publish: v.optional(v.boolean(), false),
})

export default defineEventHandler(async (event) => {
  const { id } = await getValidatedRouterParams(event, v.object({ id: v.pipe(v.string(), v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits, and dashes in the post id.")) }))
  const { body, publish, ifDigest, ...data } = await readValidatedBody(event, PostSchema)
  try {
    const post = await content.collection("posts").save(id, { data, body }, { ifDigest })
    if (publish) await content.publish({ expect: [{ collection: "posts", id, digest: post.digest }] })
    return { id: post.id, digest: post.digest, published: publish }
  }
  catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "WORKSPACE_CONFLICT") {
      throw new HTTPError({ status: 409, message: "This post changed. Reload it before saving or publishing." })
    }
    throw error
  }
})
