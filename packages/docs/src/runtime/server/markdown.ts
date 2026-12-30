import { defineContentMarkdownHandler } from "@vite-hub/content/markdown"
import { serverFetch } from "nitro"
import { useRuntimeConfig } from "nitro/runtime-config"

import { docsAppPath } from "../../navigation.ts"

import type { ContentMiddleware } from "@vite-hub/content/markdown"

const markdown = defineContentMarkdownHandler(
  () => import("../markdown-content.ts").then(module => module.docsMarkdownContent()),
  { render: request => serverFetch(request) },
)
const rawMarkdown = defineContentMarkdownHandler(
  () => import("../markdown-content.ts").then(module => module.docsMarkdownContent(true)),
)

const handler: ContentMiddleware = async (event, next) => {
  const path = new URL(event.req.url).pathname
  const raw = docsAppPath("/raw/", useRuntimeConfig().public.docs.appBase)
  if (path.startsWith(raw) && path.endsWith(".md")) return await rawMarkdown(event, next)
  return await markdown(event, next)
}

export default handler
