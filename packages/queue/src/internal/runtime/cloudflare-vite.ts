import { createCloudflareHostedWorker } from "@vite-hub/internal/runtime/cloudflare-hosted"

import { normalizeQueueOptions } from "../../config.ts"
import { getCloudflareQueueDefinitionName } from "../../integrations/cloudflare.ts"
import { getCloudflareQueueName } from "../cloudflare-resource-name.ts"
import { createCloudflareQueueBatchHandler } from "../../providers/cloudflare.ts"

import { createCloudflareRuntimeEvent, createQueueJob, runWithActiveCloudflareEnv, type CloudflareWorkerEnv, type CloudflareWorkerExecutionContext } from "../../runtime/cloudflare-shared.ts"
import { createCloudflareQueueRuntimeClient } from "./cloudflare-client.ts"
import { runQueueHandler } from "../run-handler.ts"
import type { VitehubApp } from "@vite-hub/internal/runtime/app"
import { loadQueueDefinition, runWithQueueRuntimeEvent, setQueueRuntimeConfig, setQueueRuntimeRegistry } from "./state.ts"

import type { CloudflareQueueMessageBatch, QueueDefinitionRegistry, ResolvedQueueOptions } from "../../types.ts"
import { queueErrorDiagnostics } from "../../error-diagnostics.ts"

export type CloudflareWorkerApp = VitehubApp

export interface QueueCloudflareWorkerOptions {
  app?: CloudflareWorkerApp
  definitions?: Record<string, string>
  queue?: false | ResolvedQueueOptions
  registry?: QueueDefinitionRegistry
}

export interface QueueCloudflareWorker {
  fetch: (request: Request, env: CloudflareWorkerEnv, context: CloudflareWorkerExecutionContext) => Promise<Response>
  queue: (batch: CloudflareQueueMessageBatch, env: CloudflareWorkerEnv, context: CloudflareWorkerExecutionContext) => Promise<void>
}

function createRegistryDefinitionNames(registry: QueueDefinitionRegistry | undefined, namePrefix: string): Record<string, string> | undefined {
  if (!registry) return undefined
  const definitions: Record<string, string> = {}
  for (const name of Object.keys(registry)) {
    const physicalName = getCloudflareQueueName(name, namePrefix)
    if (definitions[physicalName]) {
      throw queueErrorDiagnostics.QUEUE_NAME_COLLISION({ first: definitions[physicalName], resolved: physicalName, second: name })
    }
    definitions[physicalName] = name
  }
  return definitions
}

export function createQueueCloudflareWorker(options: QueueCloudflareWorkerOptions = {}): QueueCloudflareWorker {
  const queueConfig = options.queue === false ? false : normalizeQueueOptions(options.queue, { hosting: "cloudflare" })!
  const registry = options.registry
  const definitions = options.definitions
  const registryDefinitions = !definitions && queueConfig !== false && queueConfig.driver === "cloudflare"
    ? createRegistryDefinitionNames(registry, queueConfig.namePrefix ?? "")
    : undefined

  const applyRuntimeState = () => {
    setQueueRuntimeConfig(queueConfig, createCloudflareQueueRuntimeClient)
    setQueueRuntimeRegistry(registry)
  }

  return {
    ...createCloudflareHostedWorker({
      app: options.app,
      label: "queue",
      async onRequest({ env, executionContext, handle }) {
        applyRuntimeState()
        const runtimeEvent = createCloudflareRuntimeEvent(env, executionContext)
        return await runWithActiveCloudflareEnv(env, () => runWithQueueRuntimeEvent(runtimeEvent, () => handle(runtimeEvent.context)))
      },
    }),
    async queue(batch, env, context) {
      applyRuntimeState()
      if (queueConfig === false || queueConfig?.driver !== "cloudflare") {
        return
      }

      const runtimeEvent = createCloudflareRuntimeEvent(env, context)
      await runWithActiveCloudflareEnv(env, async () => {
        const definitionName = definitions
          ? Object.hasOwn(definitions, batch.queue) ? definitions[batch.queue] : undefined
          : registryDefinitions?.[batch.queue]
            ?? (/-[0-9a-f]{32}$/.test(batch.queue)
            && !/(?:^|-)queue--(?:[0-9a-f]{2})+$/i.test(batch.queue)
            || (queueConfig.namePrefix && !batch.queue.startsWith(queueConfig.namePrefix))
            ? undefined
            : getCloudflareQueueDefinitionName(batch.queue, queueConfig.namePrefix))
        if (!definitionName) {
          throw queueErrorDiagnostics.QUEUE_DEFINITION_NOT_FOUND({ queue: batch.queue })
        }
        const definition = await loadQueueDefinition(definitionName)
        if (!definition) {
          throw queueErrorDiagnostics.QUEUE_DEFINITION_NOT_FOUND({ queue: definitionName })
        }

        await createCloudflareQueueBatchHandler({
          concurrency: definition.concurrency,
          onError: definition.onError,
          retries: definition.retries,
          onMessage: async (message, currentBatch) => {
            await runWithQueueRuntimeEvent(runtimeEvent, async () => {
              await runQueueHandler(definition, createQueueJob(message, currentBatch), definitionName)
            })
          },
          queue: definitionName,
        })(batch)
      })
    },
  }
}
