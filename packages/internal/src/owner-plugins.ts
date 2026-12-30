/** The values that the `vitehub()` option of an owner plugin accepts, as `vite-hub` checks them. */
export type OwnerPluginOptionForm = "boolean" | "feature" | "object" | "off-or-object"

export interface OwnerPlugin {
  /** The import paths that export the plugin. */
  sources: readonly string[]
  /** The `vitehub()` option that turns the feature on. Unset when `vitehub()` adds the plugin whenever the package is installed. */
  key?: string
  /** The option inside `key` that turns the feature on, such as `tasks` in `sandbox: { tasks }`. */
  nested?: string
  /** The values that `key` accepts. `off-or-object` options are on by default. */
  form?: OwnerPluginOptionForm
}

/**
 * The owner Vite plugins, such as `hubKV()`, that `vitehub()` composes. Apps turn these features on with the `vitehub()`
 * option instead. This table is the only list: Doctor rule `vitehub/no-owner-plugins` reports an owner plugin in
 * an app config, and the `owner-plugins` codemod moves it into `vitehub()`.
 */
export const ownerPlugins: Readonly<Record<string, OwnerPlugin>> = {
  hubAgent: { sources: ["@vite-hub/agent/vite", "vite-hub/agent/vite"], key: "agent", form: "feature" },
  hubAnalytics: { sources: ["@vite-hub/analytics/vite"], key: "analytics", form: "feature" },
  hubAuth: { sources: ["@vite-hub/auth/vite"], key: "auth", form: "boolean" },
  hubBlob: { sources: ["@vite-hub/blob/vite"], key: "blob", form: "feature" },
  hubBrowser: { sources: ["@vite-hub/browser/vite"], key: "browser", form: "feature" },
  hubBundle: { sources: ["@vite-hub/bundle/vite"], key: "bundle", form: "boolean" },
  hubChannels: { sources: ["@vite-hub/channels/vite"], key: "channels", form: "feature" },
  hubCms: { sources: ["@vite-hub/cms/vite", "vite-hub/cms/vite"] },
  hubComments: { sources: ["@vite-hub/comments/vite"], key: "comments", form: "feature" },
  hubCompress: { sources: ["@vite-hub/compress/vite"], key: "compress", form: "feature" },
  hubConnections: { sources: ["@vite-hub/connections/vite"], key: "connections", form: "feature" },
  hubContent: { sources: ["@vite-hub/content/vite"] },
  hubDatabase: { sources: ["@vite-hub/database/vite"], key: "database", form: "feature" },
  hubDaemon: { sources: ["@vite-hub/daemon/vite"], key: "daemon", form: "feature" },
  hubEmail: { sources: ["@vite-hub/email/vite"], key: "email", form: "feature" },
  hubEnv: { sources: ["@vite-hub/env/vite", "vite-hub/env/vite"], key: "env", form: "off-or-object" },
  hubFlags: { sources: ["@vite-hub/flags/vite"] },
  hubForms: { sources: ["@vite-hub/forms/vite"] },
  hubQuotas: { sources: ["@vite-hub/quotas/vite"] },
  hubI18n: { sources: ["@vite-hub/i18n/vite"], key: "i18n", form: "object" },
  hubKV: { sources: ["@vite-hub/kv/vite"], key: "kv", form: "feature" },
  hubMarkdownTemplate: { sources: ["@vite-hub/markdown-template/vite"] },
  hubMcp: { sources: ["@vite-hub/mcp/vite"], key: "mcp", form: "feature" },
  hubPayments: { sources: ["@vite-hub/payments/vite"] },
  hubWebPush: { sources: ["@vite-hub/web-push/vite"], key: "webPush", form: "feature" },
  hubQueue: { sources: ["@vite-hub/queue/vite"], key: "queue", form: "feature" },
  hubRateLimit: { sources: ["@vite-hub/rate-limit/vite"], key: "rateLimit", form: "feature" },
  hubRealtime: { sources: ["@vite-hub/realtime/vite"], key: "realtime", form: "feature" },
  hubSandboxTask: { sources: ["@vite-hub/sandbox/task/vite"], key: "sandbox", nested: "tasks", form: "object" },
  hubSchedule: { sources: ["@vite-hub/schedule/vite"], key: "schedule", form: "feature" },
  hubSearch: { sources: ["@vite-hub/search/vite"] },
  hubSource: { sources: ["@vite-hub/source/vite", "vite-hub/source/vite"] },
  hubSync: { sources: ["@vite-hub/sync/vite"] },
  hubWebhooks: { sources: ["@vite-hub/webhooks/vite"] },
  hubWorkflow: { sources: ["@vite-hub/workflow/vite"], key: "workflow", form: "feature" },
  hubWorkspace: { sources: ["@vite-hub/workspace/vite"], key: "workspace", form: "feature" },
}

/** The owner plugin that `source` exports as `name`, or `undefined` when it is not one. */
export function findOwnerPlugin(source: string, name: string): OwnerPlugin | undefined {
  const plugin = Object.hasOwn(ownerPlugins, name) ? ownerPlugins[name] : undefined
  return plugin?.sources.includes(source) ? plugin : undefined
}

/** How to write the feature in `vitehub()`, such as `` `vitehub({ kv })` ``, for a Doctor or codemod message. */
export function vitehubOptionHint(name: string, plugin: OwnerPlugin): string {
  return plugin.key
    ? `\`vitehub({ ${plugin.nested ? `${plugin.key}: { ${plugin.nested} }` : plugin.key} })\``
    : `\`vitehub()\`, which adds \`${name}()\` when the package is installed`
}
