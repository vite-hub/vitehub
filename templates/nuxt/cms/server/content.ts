import { authorizeConsoleContent, defineContent, image, optional, seo } from "vite-hub/content"
import { documents, singleton } from "vite-hub/content/collections"
import { z } from "zod"
import seed from "./seed.json"

export const coverTypes = ["image/jpeg", "image/png", "image/webp", "image/avif"]
export const coverMaxMB = 8
export const isCoverPath = (path: string) => !/^_?vitehub\//i.test(path)

const title = z.string().trim().min(1)
const cover = z.string().regex(/^\/images\/[a-zA-Z0-9_/-]+\.(webp|png|jpe?g|avif)$/).optional()
const alt = z.string().optional()

export default defineContent({
  access: "public",
  authorize(context) {
    const { actor, action, collection, id } = context
    if (import.meta.dev && actor?.kind === "editor" && actor.id === "headline") {
      return collection === "pages" && id === actor.meta?.pageId && (action === "read-draft" || action === "write")
    }
    return authorizeConsoleContent(context)
  },
  seed,
  collections: {
    pages: documents({
      path: "pages/**/*.md",
      url: "/:id",
      fields: {
        title,
        cover,
        image: optional(image({ accept: coverTypes, maxSize: `${coverMaxMB}MB` })),
        alt,
        seo: seo(),
      },
    }),
    home: singleton({ path: "home.md", url: "/", fields: { title, cover, alt, seo: seo() } }),
    settings: singleton({ path: "settings.json", fields: { title, description: z.string() } }),
  },
  seo: { sitemap: true, robots: { disallow: ["/_vitehub", "/admin"] } },
})
