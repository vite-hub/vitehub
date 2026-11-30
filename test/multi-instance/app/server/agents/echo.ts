import { defineAgent } from "vite-hub/agent"
import { webChat } from "vite-hub/channels/adapters"
import { emulate } from "vite-hub/gateways"
import { languageModel } from "vite-hub/gateways/ai-sdk"

export default defineAgent({
  channels: {
    web: webChat({ route: { resumable: { owner: () => "harness", scope: "shared" } } }),
  },
  driver: { model: languageModel(emulate(), "gpt-5.1", { api: "chat" }) },
  runtime: false,
})
