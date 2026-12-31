import { describe, expect, it, vi } from "vitest";
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server";
import type { AgentInvocationRecord } from "@vite-hub/agent";

import { createUsageSummary, invocationUsage } from "../src/agent/console/usage.ts";

function invocationRecordFromUsageRecord(usageRecord: Record<string, unknown>) {
  return {
    completedAt: "2026-08-27T10:00:00.000Z",
    createdAt: "2026-08-27T10:00:00.000Z",
    cursor: "usage-invocation",
    id: "usage-invocation",
    observations: [
      {
        attributes: { "usage.record": usageRecord },
        name: "agent.invocation.finish",
        sequence: 1,
        timestamp: "2026-08-27T10:00:00.000Z",
        type: "lifecycle" as const,
      },
    ],
    status: "completed" as const,
    traceId: "usage-trace",
    updatedAt: "2026-08-27T10:00:00.000Z",
  } satisfies AgentInvocationRecord;
}

function invocationRecord(usage: Record<string, unknown>) {
  return invocationRecordFromUsageRecord({ usage });
}

function recordInvocations(record: AgentInvocationRecord) {
  const { observations: _observations, ...summary } = record;
  return {
    get: vi.fn(async () => record),
    getByRunId: vi.fn(async () => record),
    list: vi.fn(async () => ({ invocations: [summary] })),
  };
}

function usageSummary(invocations: object, extra: Parameters<typeof createUsageSummary>[1] = {}) {
  // doctor-disable-next-line typescript/evidence/no-chained-type-assertions
  return createUsageSummary(invocations as unknown as Parameters<typeof createUsageSummary>[0], {
    now: "2026-08-27T12:00:00.000Z",
    window: "24h",
    ...extra,
  });
}

describe("Console usage projection", () => {
  it("adds the cost of priced usage observations to a finish record without one", () => {
    const record = invocationRecord({ inputTokens: 100, outputTokens: 20, totalTokens: 120 });
    const usageObservation = (attributes: Record<string, unknown>) => ({
      attributes: { "usage.totalTokens": 60, ...attributes },
      name: "agent.usage.recorded",
      sequence: 0,
      timestamp: "2026-08-27T10:00:00.000Z",
      type: "run" as const,
    });
    const priced = { ...record, observations: [
      usageObservation({ "usage.costUsd": "0.25", "usage.costEstimated": true, "usage.costSource": "models.dev", "usage.hasCost": true }),
      usageObservation({ "usage.costUsd": "0.5", "usage.costEstimated": true, "usage.costSource": "models.dev", "usage.hasCost": true }),
      ...record.observations,
    ] };
    expect(invocationUsage(priced)?.cost).toEqual({ display: "~$0.75", estimated: true, source: "models.dev", usd: "0.75" });
    const partial = { ...priced, observations: [usageObservation({ "usage.hasCost": false }), ...priced.observations] };
    expect(invocationUsage(partial)?.cost).toBeUndefined();
  });

  it("uses the configured invocation model when provider usage omits it", () => {
    expect(
      invocationUsage({
        ...invocationRecord({ totalTokens: 10 }),
        annotations: { "agent.model.id": "claude-sonnet-4-5" },
      }),
    ).toEqual({
      model: "claude-sonnet-4-5",
      totalTokens: 10,
    });
  });

  it("keeps scalar totals and cost while omitting calls from truncated finish usage", async () => {
    const record = invocationRecordFromUsageRecord({
      calls: [{
        cost: { display: "$0.10", estimated: false, source: "provider", usd: "0.10" },
        model: "call-model",
        usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
      }],
      cost: { display: "$0.25", estimated: true, source: "provider", usd: "0.25" },
      model: "truncated-model",
      usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
    });
    const truncated = {
      ...record,
      observations: record.observations.map((observation) => ({
        ...observation,
        attributes: {
          ...observation.attributes,
          "vitehub.observation.truncated": true,
        },
      })),
    };

    expect(invocationUsage(truncated)).toEqual({
      cost: { display: "$0.25", estimated: true, source: "provider", usd: "0.25" },
      inputTokens: 2,
      model: "truncated-model",
      outputTokens: 3,
      totalTokens: 5,
    });

    const invocations = recordInvocations(truncated);
    await expect(usageSummary(invocations)).resolves.toMatchObject({
      models: [{ model: "truncated-model", costUsd: "0.25", totalTokens: 5 }],
      partial: true,
      sessions: [{
        id: "usage-invocation",
        partial: true,
        totals: { costAvailable: true, costUsd: "0.25", totalTokens: 5 },
      }],
      totals: {
        costAvailable: true,
        costEstimated: true,
        costUsd: "0.25",
        invocations: 1,
        totalTokens: 5,
        totalTokensAvailable: true,
      },
    });
  });

  it("reads reasoning tokens from fallback usage details", () => {
    expect(
      invocationUsage(
        invocationRecord({
          details: { reasoningOutputTokens: 4 },
          totalTokens: 10,
        }),
      ),
    ).toEqual({ reasoningTokens: 4, totalTokens: 10 });
  });

  it("prefers normalized output token details", () => {
    expect(
      invocationUsage(
        invocationRecord({
          details: { reasoningOutputTokens: 9 },
          outputTokenDetails: { reasoningTokens: 0 },
          totalTokens: 10,
        }),
      ),
    ).toEqual({ reasoningTokens: 0, totalTokens: 10 });
  });

  it("inherits the nearest compound model while flattening calls", () => {
    expect(
      invocationUsage(
        invocationRecordFromUsageRecord({
          calls: [
            {
              calls: [
                { usage: { totalTokens: 4 } },
                { model: "leaf-model", usage: { totalTokens: 6 } },
              ],
              model: "compound-model",
            },
          ],
        }),
      ),
    ).toMatchObject({
      calls: [
        { model: "compound-model", totalTokens: 4 },
        { model: "leaf-model", totalTokens: 6 },
      ],
      totalTokens: 10,
    });
  });

  it("preserves raw-only calls as unavailable model evidence", async () => {
    const record = invocationRecordFromUsageRecord({
      calls: [
        { model: "known-model", usage: { totalTokens: 10 } },
        { raw: { requestId: "raw-only" } },
      ],
      usage: { totalTokens: 15 },
    });
    const invocations = recordInvocations(record);

    expect(invocationUsage(record)).toEqual({
      calls: [{ model: "known-model", totalTokens: 10 }, {}],
      totalTokens: 15,
    });
    await expect(usageSummary(invocations)).resolves.toMatchObject({
      models: expect.arrayContaining([
        expect.objectContaining({
          model: "known-model",
          totalTokens: 10,
          totalTokensAvailable: true,
        }),
        expect.objectContaining({
          invocations: 1,
          model: "Unknown model",
          totalTokensAvailable: false,
        }),
      ]),
      totals: { totalTokens: 15, totalTokensAvailable: true },
    });
  });

  it("includes terminal invocation usage without a completed-only filter", async () => {
    const record = invocationRecord({ totalTokens: 10 });
    const invocations = recordInvocations(record);

    await expect(usageSummary(invocations)).resolves.toMatchObject({
      available: true,
      partial: false,
      totals: { invocations: 1, totalTokens: 10 },
    });
    expect(invocations.list).toHaveBeenCalledWith({
      limit: 100,
      updatedSince: "2026-08-25T12:00:00.000Z",
    });
  });

  it("preserves empty opaque cursors while scanning usage pages", async () => {
    const first = invocationRecord({ totalTokens: 10 });
    const second = {
      ...invocationRecord({ totalTokens: 20 }),
      cursor: "second-usage",
      id: "second-usage",
      traceId: "second-usage-trace",
    };
    const records = new Map([
      [first.id, first],
      [second.id, second],
    ]);
    const list = vi.fn(async (options?: { cursor?: string }) => ({
      ...(options?.cursor === undefined ? { cursor: "" } : {}),
      invocations: [options?.cursor === undefined ? first : second].map(
        ({ observations: _observations, ...summary }) => summary,
      ),
    }));
    const invocations = {
      get: vi.fn(async (id: string) => records.get(id)),
      getByRunId: vi.fn(),
      list,
    };

    await expect(usageSummary(invocations)).resolves.toMatchObject({
      available: true,
      partial: false,
      totals: { invocations: 2, totalTokens: 30 },
    });
    expect(list).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: "" }));
  });

  it("marks missing usage evidence incomplete for model totals", async () => {
    const recorded = invocationRecordFromUsageRecord({
      model: "recorded-model",
      usage: { totalTokens: 10 },
    });
    const missing = {
      ...recorded,
      cursor: "missing-usage",
      id: "missing-usage",
      observations: [],
      traceId: "missing-usage-trace",
    };
    const records = new Map([
      [recorded.id, recorded],
      [missing.id, missing],
    ]);
    const invocations = {
      get: vi.fn(async (id: string) => records.get(id)),
      getByRunId: vi.fn(),
      list: vi.fn(async () => ({
        invocations: [...records.values()].map(
          ({ observations: _observations, ...summary }) => summary,
        ),
      })),
    };

    await expect(usageSummary(invocations)).resolves.toMatchObject({
      models: [{ model: "recorded-model", totalTokens: 10, totalTokensAvailable: true }],
      partial: true,
      totals: { invocations: 2, totalTokens: 10, totalTokensAvailable: false },
    });
  });

  it("marks records that disappear after listing as incomplete", async () => {
    const invocations = {
      ...recordInvocations(invocationRecord({ totalTokens: 10 })),
      get: vi.fn(async () => undefined),
      getByRunId: vi.fn(),
    };

    await expect(usageSummary(invocations)).resolves.toMatchObject({
      available: true,
      partial: true,
      totals: { invocations: 1, totalTokensAvailable: false },
    });
  });
});

describe("Console session usage history with a custom store", () => {
  it("keeps missing usage sessions and applies filters to the complete history", async () => {
    const store = createMemoryAgentInvocationStore();
    const invocations = defineAgentInvocations({ store });
    for (let index = 0; index < 55; index++) {
      const record = invocationRecord({ totalTokens: 10 });
      await store.create({
        ...record,
        id: `session-${String(index).padStart(2, "0")}`,
        title: "Shared 100%_title",
        annotations: { "agent.model.id": "known-model" },
        threadId: "shared-thread",
        agentName: "bot",
        status: "failed",
        ...(index === 0 ? { observations: [] } : {}),
      });
    }
    await store.create({
      ...invocationRecord({ totalTokens: 999 }),
      id: "other-agent",
      title: "Shared 100%_title",
      threadId: "shared-thread",
      agentName: "other",
      status: "failed",
    });
    await store.create({
      ...invocationRecord({ totalTokens: 999 }),
      id: "completed",
      title: "Shared 100%_title",
      agentName: "bot",
    });
    const options = {
      now: "2026-08-27T12:00:00.000Z",
      window: "24h" as const,
      agentName: "bot",
      status: "failed" as const,
      search: "100%_",
    };
    const first = await createUsageSummary(invocations, options);
    expect(first).toMatchObject({
      available: true,
      sessionCount: 55,
      totals: { invocations: 55, totalTokens: 540, totalTokensAvailable: false },
    });
    expect(first.sessions).toHaveLength(50);
    const second = await createUsageSummary(invocations, {
      ...options,
      cursor: String(first.cursor),
    });
    expect(second).toMatchObject({
      sessionCount: 55,
      totals: first.totals,
      sessions: [
        { id: "session-04" },
        { id: "session-03" },
        { id: "session-02" },
        { id: "session-01" },
        {
          id: "session-00",
          models: ["known-model"],
          title: "Shared 100%_title",
          partial: true,
          totals: { totalTokensAvailable: false },
        },
      ],
    });
    expect(second.cursor).toBeUndefined();
  });

  it("rechecks filters when a session title changes after listing", async () => {
    const store = createMemoryAgentInvocationStore();
    const record = invocationRecord({ totalTokens: 10 });
    await store.create({ ...record, title: "Old title" });
    const invocations = defineAgentInvocations({ store });
    const list = invocations.list.bind(invocations);
    vi.spyOn(invocations, "list").mockImplementationOnce(async (options) => {
      const page = await list(options);
      await store.update(record.id, {
        timestamp: record.updatedAt,
        observation: {
          name: "agent.title.recorded",
          type: "lifecycle",
          sequence: 2,
          timestamp: record.updatedAt,
          attributes: { "vitehub.session.title": "New title" },
        },
      });
      return {
        ...page,
        invocations: page.invocations.map(({ usage: _usage, usageIncomplete: _incomplete, ...legacy }) => legacy),
      };
    });
    expect(
      await createUsageSummary(invocations, { now: "2026-08-27T12:00:00.000Z", search: "old" }),
    ).toMatchObject({ sessionCount: 0, sessions: [], totals: { invocations: 0 } });
  });

  it("uses the final finish evidence and preserves decimal ordering", async () => {
    const record = invocationRecord({ totalTokens: 10 });
    const repeated: AgentInvocationRecord = {
      ...record,
      observations: [
        ...record.observations,
        { ...record.observations[0]!, attributes: {}, sequence: 2 },
      ],
    };
    expect(invocationUsage(repeated)).toBeUndefined();
    const store = createMemoryAgentInvocationStore();
    for (const [id, usd] of [
      ["higher", "1.000000000000000002"],
      ["lower", "1.000000000000000001"],
    ]) {
      await store.create({
        ...invocationRecordFromUsageRecord({ cost: { usd }, usage: { totalTokens: 10 } }),
        id: id!,
      });
    }
    expect(
      await createUsageSummary(defineAgentInvocations({ store }), {
        now: "2026-08-27T12:00:00.000Z",
      }),
    ).toMatchObject({
      expensive: [{ id: "higher" }, { id: "lower" }],
      totals: { costUsd: "2.000000000000000003" },
    });
  });

  it("forwards status and updatedSince to list() and observationNames to legacy get() fallback", async () => {
    const record = invocationRecord({ totalTokens: 12 });
    const invocations = recordInvocations(record);
    await usageSummary(invocations, { status: "completed" });
    expect(invocations.list).toHaveBeenCalledWith({
      limit: 100,
      status: "completed",
      updatedSince: "2026-08-25T12:00:00.000Z",
    });
    expect(invocations.get).toHaveBeenCalledWith(record.id, {
      observationNames: ["agent.invocation.finish", "agent.usage.recorded", "otlp.usage"],
    });
  });

  it("bounds usage scans via updatedSince while keeping offset timestamps inside the window", async () => {
    const historical = Array.from({ length: 300 }, (_, index) => ({
      completedAt: "2026-07-01T10:00:00.000Z",
      createdAt: "2026-07-01T10:00:00.000Z",
      cursor: String(index + 1),
      id: `old-${index}`,
      status: "completed" as const,
      traceId: `trace-old-${index}`,
      updatedAt: "2026-07-01T10:00:00.000Z",
      usage: { totalTokens: 999 },
      usageIncomplete: false,
    }));
    const recent = [
      {
        completedAt: "2026-08-26T08:00:00-05:00",
        createdAt: "2026-08-26T08:00:00-05:00",
        cursor: "301",
        id: "offset-inside",
        status: "completed" as const,
        traceId: "trace-offset-inside",
        updatedAt: "2026-08-26T08:00:00-05:00",
        usage: { totalTokens: 15 },
        usageIncomplete: false,
      },
      {
        completedAt: "2026-08-27T10:00:00.000Z",
        createdAt: "2026-08-27T10:00:00.000Z",
        cursor: "302",
        id: "utc-inside",
        status: "completed" as const,
        traceId: "trace-utc-inside",
        updatedAt: "2026-08-27T10:00:00.000Z",
        usage: { totalTokens: 25 },
        usageIncomplete: false,
      },
    ];
    const desc = [...historical, ...recent].reverse();
    const list = vi.fn(async (options?: { cursor?: string; limit?: number; updatedSince?: string }) => {
      const before = options?.cursor === undefined ? Number.POSITIVE_INFINITY : Number(options.cursor);
      const limit = options?.limit ?? 100;
      const filtered = desc.filter(
        (item) =>
          Number(item.cursor) < before &&
          (options?.updatedSince === undefined || item.updatedAt >= options.updatedSince),
      );
      const page = filtered.slice(0, limit);
      return {
        ...(filtered.length > limit ? { cursor: page.at(-1)!.cursor } : {}),
        invocations: page,
      };
    });

    await expect(usageSummary({ list })).resolves.toMatchObject({
      available: true,
      partial: false,
      sessionCount: 2,
      totals: { invocations: 2, totalTokens: 40 },
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({
      limit: 100,
      updatedSince: "2026-08-25T12:00:00.000Z",
    });
  });
});
