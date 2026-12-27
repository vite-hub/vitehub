import type { ViteHubConsoleOperationSection } from "@vite-hub/internal/console"

const oauth = ["oauth2"]
const stored = ["api-key", "app-password", "chatgpt", "oauth2"]

/** Console section of the app's Connections. It lists `connections.list`, and connects and revokes OAuth Connections. */
export const connectionsConsoleSection: ViteHubConsoleOperationSection = {
  description: "Connect, reconnect, and revoke the provider accounts of the app.",
  icon: "i-vitehub-connections",
  id: "connections",
  label: "Connections",
  view: {
    actionCommand: "setupCommand",
    actions: [
      { input: { name: "name" }, label: "Connect", operation: "connections.connect", tab: true, when: { credential: oauth, status: ["disconnected", "revoked"] } },
      { input: { name: "name" }, label: "Reconnect", operation: "connections.connect", tab: true, when: { credential: oauth, status: ["connected", "reauth_required"] } },
      { confirm: "Revoke {name}? Calls that use it fail until someone connects it again.", input: { name: "name" }, label: "Revoke", operation: "connections.revoke", when: { credential: stored, status: ["connected", "reauth_required"] } },
    ],
    columns: [
      { key: "name", label: "Connection", secondary: "provider" },
      { format: "excerpt", key: "account", label: "Account", secondary: "credentialLabel" },
      { format: "status", key: "status", label: "Status", secondary: "keyError", tones: { connected: "success", reauth_required: "warning" } },
      { format: "datetime", key: "refreshedAt", label: "Refreshed" },
    ],
    kind: "operation-view",
    notice: "",
    operation: "connections.list",
  },
}
