import { defineMcpHooks } from "vite-hub/mcp"

import { mcpApiKeyCaller } from "./utils/mcp.ts"

export default defineMcpHooks({ verifyToken: ({ event }) => mcpApiKeyCaller(event.req) })
