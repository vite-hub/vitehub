import { cmsConsoleAuthorize } from "vite-hub/cms/access"
import { defineConsoleAuthorize } from "vite-hub/console/auth"

export default defineConsoleAuthorize(cmsConsoleAuthorize)
