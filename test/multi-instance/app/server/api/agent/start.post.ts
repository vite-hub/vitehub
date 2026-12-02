import { defineHandler, readBody } from "h3"
import { runAgent } from "vite-hub/agent"

import echo from "../../agents/echo"

export default defineHandler(async (event) => {
  const { prompt } = await readBody<{ prompt: string }>(event) ?? { prompt: "" }
  void runAgent(echo, { prompt })
  return { started: true }
})
