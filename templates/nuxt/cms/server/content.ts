import { authorizeConsoleContent, defineContent, image, optional, seo } from "vite-hub/content"
import { documents, singleton } from "vite-hub/content/collections"
import { z } from "zod"
import seed from "./seed.json"

export const postDate = z.iso.date()
export const coverTypes = ["image/jpeg", "image/png", "image/webp", "image/avif"]
export const coverMaxMB = 8
export const isCoverPath = (path: string) => !/^_?vitehub\//i.test(path)

const title = z.string().trim().min(1)

export default defineContent({
  access: "public",
  authorize(context) {
    const { actor, action, collection, id } = context
    if (import.meta.dev && actor?.kind === "editor" && actor.id === "headline") {
      return collection === "posts" && id === actor.meta?.postId && (action === "read-draft" || action === "write")
    }
    return authorizeConsoleContent(context)
  },
  seed,
  collections: {
    posts: documents({
      path: "posts/**/*.md",
      url: "/posts/:id",
      fields: {
        title,
        date: postDate,
        cover: z.string().regex(/^\/images\/[a-zA-Z0-9_/-]+\.(webp|png|jpe?g|avif)$/).optional(),
        image: optional(image({ accept: coverTypes, maxSize: `${coverMaxMB}MB` })),
        alt: z.string().optional(),
        seo: seo(),
      },
    }),
    pages: documents({ path: "pages/**/*.md", url: "/pages/:id", fields: { title, seo: seo() } }),
    home: singleton({ path: "home.md", url: "/", fields: { title, seo: seo() } }),
    settings: singleton({ path: "settings.json", fields: { title, description: z.string() } }),
  },
  seo: { sitemap: true, robots: { disallow: ["/_vitehub", "/admin"] }, rss: true },
})
