import { cmsCommentsAuthorize } from "vite-hub/cms/access"
import { defineComments } from "vite-hub/comments"

export const comments = defineComments({ authorize: cmsCommentsAuthorize, database: "content" })
