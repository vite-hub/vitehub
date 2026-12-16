
import { apiKey, defineConnection } from "vite-hub/connections"
export default defineConnection({ provider: apiKey({ fallback: () => "test-key", origins: ["https://example.com"] }) })
