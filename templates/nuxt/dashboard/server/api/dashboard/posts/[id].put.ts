import { defineEventHandler, getValidatedRouterParams, HTTPError, readValidatedBody } from "vite-hub/server"
import { z } from "zod"
import content from "../../../content"

const PostSchema = z.object({
  title: z.string().trim().min(1),
  description: z.string().trim().default(""),
  date: z.iso.date(),
  body: z.string(),
  ifDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  publish: z.boolean().default(false),
})

export default defineEventHandler(async (event) => {
  const { id } = await getValidatedRouterParams(event, z.object({ id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits, and dashes in the post id.") }))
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
