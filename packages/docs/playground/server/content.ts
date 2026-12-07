import { docsCollection } from "@vite-hub/docs"
import { cmsContentAuthorize } from "vite-hub/cms/access"
import { defineContent, image, optional } from "vite-hub/content"
import { documents } from "vite-hub/content/collections"
import { z } from "zod"

const semver = z.string().regex(/^\d+\.\d+\.\d+$/, "Use a version such as 1.4.0.")

export default defineContent({
  store: { database: "content" },
  authorize: cmsContentAuthorize,
  collections: {
    docs: docsCollection(),
    blog: documents({
      path: "blog/*.md",
      url: "/blog/:id",
      label: { singular: "Post", plural: "Blog" },
      fields: {
        title: z.string().min(1, "Add a title."),
        description: z.string().min(1).max(200, "Keep the description under 200 characters."),
        date: z.coerce.date(),
        authors: z.array(z.string()).min(1, "Add an author."),
        tags: z.array(z.string()).default([]),
        cover: optional(image({ store: "media" })),
      },
    }),
    changelog: documents({
      path: "changelog/*.md",
      url: "/changelog/:id",
      label: { singular: "Release", plural: "Changelog" },
      titleField: "title",
      fields: {
        version: semver,
        title: z.string().min(1, "Add a one-line summary of the release."),
        date: z.coerce.date(),
        breaking: z.boolean().default(false),
      },
    }),
    authors: documents({
      path: "authors/*.yaml",
      label: { singular: "Author", plural: "Authors" },
      fields: {
        name: z.string().min(1),
        role: z.string().min(1),
        bio: z.string().max(280, "Keep the bio under 280 characters."),
        github: z.string().regex(/^[\w-]+$/, "Use the GitHub login, without @.").optional(),
      },
    }),
  },
})
