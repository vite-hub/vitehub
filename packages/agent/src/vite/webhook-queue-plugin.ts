interface WebhookQueuePluginOptions {
  queueExports: string
  imports: { channels: string, internal: string }
  libsqlState: boolean
  persistent: boolean
  recoveryLeases: string | undefined
  shutdown: { drainMs?: number } | undefined
  startDelayMs: number
  webhook: { aliases: Record<string, unknown>, routePattern: string } | undefined
}

/** The Nitro plugin that starts the webhook queues. It loads the webhook routes when the queue starts, not at server start. */
export function webhookQueuePluginSource({ queueExports, imports, libsqlState, persistent, recoveryLeases, shutdown, startDelayMs, webhook }: WebhookQueuePluginOptions): string {
  return [
    `import { ${shutdown ? "drainInlineChatInvocations, " : ""}${persistent ? "onAgentRoutesLoad, registerChannelTaskQueueStarter, " : ""}onShutdown } from ${JSON.stringify(imports.internal)}`,
    `import { webhookQueueShutdown } from ${JSON.stringify(imports.channels)}`,
    ...(recoveryLeases ? [`import { agentRecoveryLeases } from ${JSON.stringify(recoveryLeases)}`] : []),
    "",
    "export default function viteHubWebhookQueuePlugin(nitroApp) {",
    "  let stop",
    "  let stopping",
    "  let closed = false",
    "  let waitUntil",
    "  let startTimer",
    "  let starting",
    ...(persistent ? ["  let unregisterTaskQueueStarter"] : []),
    "  function shutdownWebhookQueues() {",
    "    closed = true",
    "    clearTimeout(startTimer)",
    ...(persistent ? ["    unregisterTaskQueueStarter?.()"] : []),
    "    if (!stopping) stopping = stop?.()",
    "    if (stopping) waitUntil?.(stopping)",
    "    return stopping",
    "  }",
    "  function startWebhookQueues(recoverInterruptedBefore, event) {",
    "    if (closed || stop || stopping) return",
    '    return starting ??= import("./webhook-queue").then(routes => {',
    "      if (closed) return",
    `      const { ${queueExports} } = routes`,
    ...(!persistent ? ["      waitUntil = waitUntilFromContext(event)"] : []),
    ...(libsqlState ? ["      void warmWebhookRoutes()"] : []),
    `      stop = resumeWebhookQueues(waitUntil, recoverInterruptedBefore${recoveryLeases ? ", agentRecoveryLeases()" : ""})`,
    "    }).catch(error => {",
    "      starting = undefined",
    "      throw error",
    "    })",
    "  }",
    ...(persistent
      ? [
          "  const startedAt = performance.timeOrigin",
          "  // Start one second after the server starts, so the Agent routes do not compile while the server answers its",
          "  // first requests, or at once when a request loads them. Invocations that started before this process are",
          "  // interrupted unless a queued delivery runs them again or a live run in another process holds their claim.",
          "  // The warm-up builds registrations, secrets, and State before the first delivery needs them.",
          "  // /_vitehub/ready starts it at once and answers 503 until it finishes.",
          "  function startNow() {",
          "    clearTimeout(startTimer)",
          "    if (closed || stop) return",
          "    return startWebhookQueues(startedAt)",
          "  }",
          "  function startBackground() {",
          "    startNow()?.catch(error => console.error('[vitehub] Webhook queue startup failed.', error))",
          "  }",
          "  if (!import.meta.prerender) {",
          "    unregisterTaskQueueStarter = registerChannelTaskQueueStarter(startNow)",
          `    startTimer = setTimeout(startBackground, ${JSON.stringify(startDelayMs)})`,
          "    onAgentRoutesLoad(startBackground)",
          "  }",
          ...(shutdown
            ? [
                "  // Inline Chat invocations post a restart notice when the drain interrupts them, and the",
                "  // next process retries them once. The queue replays the deliveries that it aborts.",
                "  if (!import.meta.dev && !import.meta.prerender) {",
                ...(shutdown.drainMs !== undefined
                  ? [`    if (typeof process === 'object' && process?.env && !process.env.VITEHUB_SHUTDOWN_DRAIN_MS) process.env.VITEHUB_SHUTDOWN_DRAIN_MS = ${JSON.stringify(String(shutdown.drainMs))}`]
                  : []),
                "    onShutdown(nitroApp, 'agent.chat', ({ timeoutMs }) => drainInlineChatInvocations({ timeoutMs }))",
                "  }",
              ]
            : []),
        ]
      : [
          `  const webhookRoutePattern = new RegExp(${JSON.stringify(webhook!.routePattern)});`,
    `  const webhookAliases = ${JSON.stringify(webhook!.aliases)};`,
    "  nitroApp.hooks.hook('request', event => {",
          "    const pathname = new URL(event?.path || '/', 'http://vitehub.local').pathname.replace(/\\/+$/, '') || '/';",
          "    if (stop || !(webhookAliases[pathname] || webhookRoutePattern.test(pathname))) return;",
          "    return startWebhookQueues(undefined, event)",
          "  })",
        ]),
    "  onShutdown(nitroApp, 'agent.webhook-queues', async () => {",
    "    await shutdownWebhookQueues()",
    "    await webhookQueueShutdown()",
    "  })",
    "}",
    "",
  ].join("\n")
}
