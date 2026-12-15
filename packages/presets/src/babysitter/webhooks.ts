/** Tracks verified local webhook work through inbox commit and the host response. */
import type { AgentProcessHostIntake } from "@vite-hub/agent/process";
import type { GitHubInboxDeliveryResult, PullRequestInbox } from "./inbox/store.ts";

interface WebhookTiming {
  route?: number;
  prepare: number;
  transactionWait: number;
  update: number;
  persist: number;
  afterCommit: number;
  total: number;
}

const windowSize = 1000;
const slowMs = 5000;
const holdMs = 30_000;

/** Only slow webhooks trigger a background I/O sample. Each matching sample expires independently of traffic. */
export function createWebhookMonitor(sample?: (signal: AbortSignal) => Promise<number | undefined>, now = () => performance.now()) {
  const ring: WebhookTiming[] = [];
  let accepted = 0, duplicates = 0, failures = 0, sampleFailures = 0;
  let nextSample = 0, pausedUntil = 0;
  let sampling = false;
  let ioPressure: number | undefined;
  const localPaused = () => now() < pausedUntil;
  const p99 = (key: keyof WebhookTiming) => {
    const values = ring.flatMap(item => item[key] ?? []).sort((a, b) => a - b);
    const value = values[Math.ceil(values.length * 0.99) - 1];
    return value === undefined ? undefined : Math.round(value);
  };
  return {
    localPaused,
    failed() { failures++; },
    record(timing: WebhookTiming, duplicate = false) {
      ring[accepted++ % windowSize] = timing;
      if (duplicate) duplicates++;
      if (!sample || timing.total < slowMs || sampling || now() < nextSample) return;
      const started = now();
      sampling = true;
      nextSample = started + 5000;
      void Promise.resolve().then(() => sample(AbortSignal.timeout(1000))).catch(() => undefined).then(value => {
        sampling = false;
        ioPressure = value;
        if (value === undefined) sampleFailures++;
        pausedUntil = value !== undefined && value >= 0.25 ? started + holdMs : 0;
      });
    },
    health() {
      return {
        accepted, duplicates, failures, samples: ring.length, routeSamples: ring.filter(row => row.route !== undefined).length,
        p99Ms: {
          route: p99("route"), prepare: p99("prepare"), transactionWait: p99("transactionWait"), update: p99("update"),
          persist: p99("persist"), afterCommit: p99("afterCommit"), total: p99("total"),
        },
        localPaused: localPaused(), ioPressure, sampleFailures,
      };
    },
  };
}

/** A local 202 always follows a committed delivery, even when several requests race for the same ID. */
export function createWebhookIntake(options: {
  inbox: PullRequestInbox;
  monitor: ReturnType<typeof createWebhookMonitor>;
  observe(event: string, payload: unknown): boolean;
  afterCommit(event: string, payload: unknown, result: GitHubInboxDeliveryResult, enrolled: boolean): Promise<void>;
}): AgentProcessHostIntake {
  return async ({ deliveryId, event, payload, routeStartedAt }) => {
    const start = performance.now();
    const marks = { parsed: 0, transaction: 0, persist: 0 };
    try {
      const enrolled = options.observe(event, payload);
      const result = await options.inbox.ingest(deliveryId, event, payload, undefined, marks);
      const committed = performance.now();
      await options.afterCommit(event, payload, result, enrolled);
      const response = Response.json(result, { status: 202 });
      const end = performance.now();
      const persist = result.duplicate ? committed : marks.persist;
      options.monitor.record({
        route: routeStartedAt === undefined ? undefined : start - routeStartedAt,
        prepare: marks.parsed - start, transactionWait: marks.transaction - marks.parsed,
        update: persist - marks.transaction, persist: committed - persist,
        afterCommit: end - committed, total: end - (routeStartedAt ?? start),
      }, result.duplicate);
      return response;
    } catch (error) {
      options.monitor.failed();
      throw error;
    }
  };
}
