import { defineAgent } from '@vite-hub/agent'
import { webChat } from 'vite-hub/channels/adapters'

export default defineAgent({
  channels: { web: webChat() },
  driver: { run: () => ({ text: 'netlify fixture' }) },
})
