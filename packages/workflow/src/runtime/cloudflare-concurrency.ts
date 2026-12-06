import { DurableObject } from "cloudflare:workers"

import { createCloudflareConcurrencyCounter } from "./cloudflare-concurrency-counter.ts"

import type { CounterState } from "./cloudflare-concurrency-counter.ts"

/**
 * Counts the runs of one Workflow that sets `concurrency`. The Workflow build exports it from the Worker and binds it as
 * `VITEHUB_WORKFLOW_CONCURRENCY`, with one instance for each Workflow name.
 */
export class ViteHubWorkflowConcurrency extends DurableObject<Record<string, unknown>> {
  private readonly counter: ReturnType<typeof createCloudflareConcurrencyCounter>

  constructor(ctx: CounterState, env: Record<string, unknown>) {
    super(ctx, env)
    this.counter = createCloudflareConcurrencyCounter(ctx, env)
  }

  async acquire(run: string, limit: number, binding: string): Promise<boolean> {
    return await this.counter.acquire(run, limit, binding)
  }

  async holds(run: string): Promise<boolean> {
    return await this.counter.holds(run)
  }

  async release(run: string): Promise<void> {
    await this.counter.release(run)
  }
}
