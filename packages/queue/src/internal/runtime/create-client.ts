import type { QueueClient, QueueDriverOptions } from "../../types.ts"

export async function createQueueClient(options: QueueDriverOptions): Promise<QueueClient> {
  if (options.driver === "cloudflare") {
    const { createCloudflareQueueRuntimeClient } = await import("./cloudflare-client.ts")
    return await createCloudflareQueueRuntimeClient(options)
  }

  if (options.driver === "local") {
    const { createLocalQueueRuntimeClient } = await import("./local-client.ts")
    return await createLocalQueueRuntimeClient({
      base: options.base,
      cache: options.cache,
      driver: options.driver,
      queue: options.queue,
      rules: options.rules,
    })
  }

  if (options.driver === "postgres") {
    const { createPostgresQueueRuntimeClient } = await import("#vitehub/queue/node-client")
    return await createPostgresQueueRuntimeClient(options)
  }

  const { createVercelQueueRuntimeClient } = await import("./vercel-client.ts")
  return await createVercelQueueRuntimeClient(options)
}
