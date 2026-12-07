import { createNetlifyQueueClient } from "../../providers/netlify.ts"

import type { QueueClient, QueueDriverOptions } from "../../types.ts"
import { queueErrorDiagnostics } from "../../error-diagnostics.ts"

export async function createNetlifyQueueRuntimeClient(options: QueueDriverOptions): Promise<QueueClient> {
  if (options.driver !== "netlify") {
    throw queueErrorDiagnostics.QUEUE_DRIVER_MISMATCH({ driver: options.driver, expected: "netlify" })
  }
  return await createNetlifyQueueClient(options)
}
