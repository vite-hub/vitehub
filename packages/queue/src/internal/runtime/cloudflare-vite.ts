import { createCloudflareHostedWorker } from "@vite-hub/internal/runtime/cloudflare-hosted"

import { normalizeQueueOptions } from "../../config.ts"
import { getCloudflareQueueDefinitionName } from "../../integrations/cloudflare.ts"
import { cloudflareQueueDefinitionNames } from "../cloudflare-resource-name.ts"
import { createCloudflareQueueBatchHandler } from "../../drivers/cloudflare.ts"

import { createCloudflareRuntimeEvent, createQueueJob, runWithActiveCloudflareEnv, type CloudflareWorkerEnv, type CloudflareWorkerExecutionContext } from "../../runtime/cloudflare-shared.ts"
import { createCloudflareQueueRuntimeClient } from "./cloudflare-client.ts"
import { runQueueJob } from "../run-handler.ts"
import type { VitehubApp } from "@vite-hub/internal/runtime/app"
import { getQueueRuntimeClientFactory, getQueueRuntimeConfig, getQueueRuntimeRegistry, loadQueueDefinition, runWithQueueRuntimeEvent, setQueueRuntimeConfig, setQueueRuntimeRegistry } from "./state.ts"

import type { CloudflareQueueMessageBatch, QueueDefinition, QueueDefinitionRegistry, ResolvedQueueOptions } from "../../types.ts"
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

export function createQueueCloudflareWorker(options: QueueCloudflareWorkerOptions = {}): QueueCloudflareWorker {
  const queueConfig = options.queue === false ? false : normalizeQueueOptions(options.queue, { hosting: "cloudflare" })!
  const registry = options.registry
  const definitions = options.definitions
  const registryDefinitions = !definitions && registry && queueConfig !== false && queueConfig.driver === "cloudflare"
    ? cloudflareQueueDefinitionNames(Object.keys(registry), queueConfig.namePrefix)
    : undefined

  const batchHandlers = new Map<string, { definition: QueueDefinition, handler: (batch: CloudflareQueueMessageBatch) => Promise<void> }>()

  const applyRuntimeState = () => {
    if (getQueueRuntimeConfig() !== queueConfig || getQueueRuntimeClientFactory() !== createCloudflareQueueRuntimeClient) {
      setQueueRuntimeConfig(queueConfig, createCloudflareQueueRuntimeClient)
    }
    if (getQueueRuntimeRegistry() !== registry) {
      setQueueRuntimeRegistry(registry)
    }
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
          : registryDefinitions?.get(batch.queue)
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

        let cached = batchHandlers.get(definitionName)
        if (!cached || cached.definition !== definition) {
          cached = {
            definition,
            handler: createCloudflareQueueBatchHandler({
              concurrency: definition.concurrency,
              deadLetter: definition.deadLetter,
              onError: definition.onError,
              retries: definition.retries,
              onMessage: (message, currentBatch) => runQueueJob(definition, createQueueJob(message, currentBatch), definitionName),
              queue: definitionName,
            }),
          }
          batchHandlers.set(definitionName, cached)
        }

        await runWithQueueRuntimeEvent(runtimeEvent, () => cached.handler(batch))
      })
    },
  }
}
