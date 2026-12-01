import type { DeploymentEnvEntry } from "@vite-hub/internal/build/deployment-plan-output"

import { postgresQueueUrlVariable, queueWorkersVariable } from "./config.ts"

import type { ResolvedQueueOptions } from "./types.ts"

const owners = ["queue"]

/**
 * The variables that Queue reads on the deployed host. The `postgres` provider reads `QUEUE_POSTGRES_URL`, which is
 * required unless the build found a Postgres Default Database to borrow, and the optional `QUEUE_WORKERS`. The `vercel`
 * provider reads the optional `QUEUE_REGION`. Cloudflare Queues and the `local` provider read none.
 */
export function queueDeploymentEnv(queue: false | ResolvedQueueOptions | undefined): DeploymentEnvEntry[] {
  if (!queue) return []
  if (queue.driver === "postgres") {
    return [
      { names: [postgresQueueUrlVariable], required: !queue.database, secret: true, hasDefault: Boolean(queue.database), owners },
      { names: [queueWorkersVariable], required: false, secret: false, hasDefault: true, owners },
    ]
  }
  if (queue.driver === "vercel") {
    return [{ names: ["QUEUE_REGION"], required: false, secret: false, hasDefault: false, owners }]
  }
  return []
}
