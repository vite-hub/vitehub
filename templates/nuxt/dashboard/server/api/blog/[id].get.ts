import { defineEventHandler, getRouterParam, HTTPError } from "vite-hub/server"
import { renderContentHtml } from "vite-hub/content"
import content from "../../content"

export default defineEventHandler(async (event) => {
  const post = await content.collection("posts").get(getRouterParam(event, "id")!)
  if (!post) throw new HTTPError({ status: 404, message: "No post has this id." })
  return { id: post.id, ...post.data, html: await renderContentHtml(post) }
})
