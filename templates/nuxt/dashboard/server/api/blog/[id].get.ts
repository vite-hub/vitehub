import { defineEventHandler, getRouterParam, HTTPError } from "h3"
import { renderContentHtml } from "vite-hub/content"
import content from "../../content"

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id")!
  const [post, page] = await Promise.all([content.collection("posts").get(id), content.get(`/posts/${id}`)])
  if (!post || !page) throw new HTTPError({ status: 404, message: "No post has this id." })
  return { id, ...post.data, html: await renderContentHtml({ nodes: page.nodes.filter(node => !Array.isArray(node) || node[0] !== "properties") }) }
})
