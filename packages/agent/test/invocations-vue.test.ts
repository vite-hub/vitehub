import { effectScope, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAgentInvocation, useAgentInvocations } from "../src/invocations-vue.ts";

import type { TraceEventLogEntry } from "@vite-hub/runtime";
import type { AgentInvocationListResult, AgentInvocationRecord } from "../src/invocations.ts";
import type {
  AgentInvocationDetailResult,
  AgentInvocationRequester,
} from "../src/invocations-vue.ts";

interface RequestCall {
  options: Parameters<AgentInvocationRequester>[1];
  path: string;
  reject: (error: unknown) => void;
  resolve: (value: any) => void;
}

function controlledRequester() {
  const calls: RequestCall[] = [];
  const request: AgentInvocationRequester = (path, options) =>
    new Promise<unknown>((resolve, reject) => {
      options.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
      calls.push({ options, path, reject, resolve });
    });
  return { calls, request };
}

function record(id: string): AgentInvocationRecord {
  return {
    createdAt: "2026-08-22T12:00:00.000Z",
    cursor: id,
    id,
    observations: [],
    status: "running",
    traceId: `trace-${id}`,
    updatedAt: "2026-08-22T12:00:00.000Z",
  };
}

function observation(sequence: number): TraceEventLogEntry {
  return {
    name: "agent.invocation.running",
    sequence,
    timestamp: "2026-08-22T12:00:00.000Z",
    type: "lifecycle",
  };
}

async function settle() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Agent Invocation Vue composables", () => {
  it("reports successful list and detail refreshes", async () => {
    const listSuccess = vi.fn();
    const detailSuccess = vi.fn();
    const request = vi.fn(async (path: string) => path.endsWith("/inv-1")
      ? { invocation: record("inv-1"), observations: [observation(1)] }
      : { invocations: [record("inv-1")] });
    const scope = effectScope();
    const resources = scope.run(() => ({
      detail: useAgentInvocation("inv-1", { immediate: false, onSuccess: detailSuccess, request }),
      list: useAgentInvocations({ immediate: false, onSuccess: listSuccess, request }),
    }))!;

    await resources.list.refresh();
    await resources.detail.refresh();

    expect(listSuccess).toHaveBeenCalledOnce();
    expect(detailSuccess).toHaveBeenCalledOnce();
    scope.stop();
  });

  it("does not report a successful detail request when no invocation is selected", async () => {
    const onSuccess = vi.fn();
    const request = vi.fn();
    const scope = effectScope();
    const resource = scope.run(() =>
      useAgentInvocation(undefined, { immediate: false, onSuccess, request }),
    )!;

    await expect(resource.refresh()).resolves.toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    scope.stop();
  });

  it("uses the same-origin endpoint with an application requester", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ invocations: [] }), {
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const scope = effectScope();
    const requestUnknown = (path: string, options: { signal?: AbortSignal }): Promise<unknown> => fetch(path, options).then(response => response.json());
    const request = requestUnknown as AgentInvocationRequester;
    const resource = scope.run(() => useAgentInvocations({ immediate: false, request }))!;

    await expect(resource.refresh()).resolves.toEqual({ invocations: [] });
    expect(fetchMock).toHaveBeenCalledWith("/api/invocations", {
      signal: expect.any(AbortSignal),
    });
    scope.stop();
  });

  it("reacts to list queries and ignores superseded requests", async () => {
    const { calls, request } = controlledRequester();
    const query = ref({ status: ["queued", "running"], limit: 20 });
    const scope = effectScope();
    const resource = scope.run(() =>
      useAgentInvocations({
        baseURL: "/internal/invocations",
        query,
        request,
      }),
    )!;

    expect(calls[0]!.path).toBe("/internal/invocations?status=queued&status=running&limit=20");
    expect(resource.isLoading.value).toBe(true);

    query.value = { status: ["finished"], limit: 10 };
    await nextTick();
    expect(calls[0]!.options.signal?.aborted).toBe(true);
    expect(calls[1]!.path).toBe("/internal/invocations?status=finished&limit=10");

    calls[1]!.resolve({
      cursor: "next",
      invocations: [record("inv-2")],
      remainingStatuses: ["completed"],
    } satisfies AgentInvocationListResult);
    await settle();
    expect(resource.invocations.value).toEqual([record("inv-2")]);
    expect(resource.cursor.value).toBe("next");
    expect(resource.remainingStatuses.value).toEqual(["completed"]);
    expect(resource.isLoading.value).toBe(false);
    expect(resource.error.value).toBeNull();

    const older = resource.loadMore();
    expect(calls[2]!.path).toBe(
      "/internal/invocations?status=finished&limit=10&cursor=next",
    );
    calls[2]!.resolve({ invocations: [record("inv-3")] } satisfies AgentInvocationListResult);
    await older;
    expect(resource.invocations.value).toEqual([record("inv-2"), record("inv-3")]);
    expect(resource.cursor.value).toBeUndefined();
    expect(resource.remainingStatuses.value).toEqual([]);
    scope.stop();
  });

  it("loads invocation observations with a reactive encoded id", async () => {
    const { calls, request } = controlledRequester();
    const id = ref<string | undefined>("team/invocation 1");
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocation(id, { request }))!;

    expect(calls[0]!.path).toBe("/api/invocations/team%2Finvocation%201");
    calls[0]!.resolve({
      invocation: record("team/invocation 1"),
      observations: [observation(1)],
    } satisfies AgentInvocationDetailResult);
    await settle();
    expect(resource.invocation.value?.id).toBe("team/invocation 1");
    expect(resource.observations.value).toEqual([observation(1)]);

    id.value = undefined;
    await settle();
    expect(resource.invocation.value).toBeNull();
    expect(resource.observations.value).toEqual([]);

    id.value = "inv-2";
    await nextTick();
    expect(calls[1]!.path).toBe("/api/invocations/inv-2");
    scope.stop();
    expect(calls[1]!.options.signal?.aborted).toBe(true);
    expect(resource.isLoading.value).toBe(false);
  });

  it("requests and appends only observations after the latest sequence", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() =>
      useAgentInvocation("inv-1", { immediate: false, request }),
    )!;

    const initial = resource.refresh();
    expect(calls[0]!.path).toBe("/api/invocations/inv-1");
    calls[0]!.resolve({
      invocation: record("inv-1"),
      observationCursor: "cursor-1",
      observations: [observation(1)],
    } satisfies AgentInvocationDetailResult);
    await initial;

    const poll = resource.refresh();
    expect(calls[1]!.path).toBe(
      "/api/invocations/inv-1?observationCount=1&observationCursor=cursor-1",
    );
    calls[1]!.resolve({
      appendObservations: true,
      invocation: record("inv-1"),
      observationCursor: "cursor-2",
      observations: [observation(2)],
    } satisfies AgentInvocationDetailResult);
    await poll;

    expect(resource.observations.value).toEqual([observation(1), observation(2)]);
    scope.stop();
  });

  it("loads a full detail when the invocation endpoint changes", async () => {
    const { calls, request } = controlledRequester();
    const baseURL = ref("/first/invocations");
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocation("inv-1", { baseURL, request }))!;

    calls[0]!.resolve({
      invocation: record("inv-1"),
      observations: [observation(1)],
    } satisfies AgentInvocationDetailResult);
    await settle();

    baseURL.value = "/second/invocations";
    await nextTick();
    expect(calls[1]!.path).toBe("/second/invocations/inv-1");
    calls[1]!.resolve({
      invocation: record("inv-1"),
      observations: [observation(10)],
    } satisfies AgentInvocationDetailResult);
    await settle();

    expect(resource.observations.value).toEqual([observation(10)]);
    scope.stop();
  });

  it("does not paginate while refreshing the first page", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({
      cursor: "next",
      invocations: [record("inv-1")],
    } satisfies AgentInvocationListResult);
    await settle();

    const refresh = resource.refresh();
    expect(resource.isLoading.value).toBe(true);
    await expect(resource.loadMore()).resolves.toBeUndefined();
    expect(calls).toHaveLength(2);

    calls[1]!.resolve({ invocations: [record("inv-2")] } satisfies AgentInvocationListResult);
    await refresh;
    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual(["inv-2", "inv-1"]);
    scope.stop();
  });

  it("keeps lazy-loaded pages and refreshes their pagination frontier when polling", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2"), record("inv-1")] });
    await settle();
    const loadMore = resource.loadMore();
    calls[1]!.resolve({ cursor: "page-3", invocations: [record("inv-0")] });
    await loadMore;

    const refresh = resource.refresh();
    calls[2]!.resolve({ cursor: "new-page-2", invocations: [record("inv-3"), record("inv-2")] });
    await refresh;

    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual(["inv-3", "inv-2", "inv-1", "inv-0"]);
    expect(resource.cursor.value).toBe("new-page-2");

    const refreshedPages = resource.loadMore();
    expect(calls[3]!.path).toContain("cursor=new-page-2");
    calls[3]!.resolve({ cursor: "new-page-3", invocations: [record("inv-1"), record("inv-0")] });
    await settle();
    expect(calls[4]!.path).toContain("cursor=new-page-3");
    calls[4]!.resolve({ invocations: [record("inv-transitioned")] });
    await refreshedPages;

    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual([
      "inv-3",
      "inv-2",
      "inv-1",
      "inv-0",
      "inv-transitioned",
    ]);
    scope.stop();
  });

  it("lets pagination finish across repeated poll intervals", async () => {
    vi.useFakeTimers();
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ pollInterval: 100, request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2"), record("inv-1")] });
    await settle();

    const replay = resource.loadMore();
    calls[1]!.resolve({ cursor: "page-3", invocations: [record("inv-2"), record("inv-1")] });
    await settle();
    expect(calls[2]!.path).toContain("cursor=page-3");

    for (let poll = 0; poll < 3; poll++) {
      await vi.advanceTimersByTimeAsync(100);
      expect(calls).toHaveLength(3);
      expect(calls[2]!.options.signal?.aborted).toBe(false);
      expect(resource.loadMoreError.value).toBeNull();
    }

    calls[2]!.resolve({ invocations: [record("inv-0")] });
    await replay;
    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual(["inv-2", "inv-1", "inv-0"]);
    expect(resource.loadMoreError.value).toBeNull();

    await vi.advanceTimersByTimeAsync(100);
    expect(calls[3]!.path).toBe("/api/invocations");
    scope.stop();
  });

  it("refreshes duplicate summaries while replaying pagination", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-1")] });
    await settle();

    const replay = resource.loadMore();
    calls[1]!.resolve({
      cursor: "page-3",
      invocations: [{
        ...record("inv-1"),
        completedAt: "2026-08-22T12:01:00.000Z",
        status: "completed",
        updatedAt: "2026-08-22T12:01:00.000Z",
      }],
    });
    await settle();
    calls[2]!.resolve({ invocations: [record("inv-0")] });
    await replay;

    expect(resource.invocations.value).toEqual([
      expect.objectContaining({ id: "inv-1", status: "completed" }),
      record("inv-0"),
    ]);
    scope.stop();
  });

  it("bounds duplicate-page replay per load-more request", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-1")] });
    await settle();

    const replay = resource.loadMore();
    calls[1]!.resolve({ cursor: "page-3", invocations: [record("inv-1")] });
    await settle();
    calls[2]!.resolve({ cursor: "page-4", invocations: [record("inv-1")] });
    await replay;

    expect(calls).toHaveLength(3);
    expect(resource.cursor.value).toBe("page-4");
    expect(resource.isLoadingMore.value).toBe(false);

    const next = resource.loadMore();
    calls[3]!.resolve({ invocations: [record("inv-0")] });
    await next;
    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual(["inv-1", "inv-0"]);
    scope.stop();
  });

  it("reports a pagination cycle instead of silently keeping a repeated cursor", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-1")] });
    await settle();

    const loadMore = resource.loadMore();
    calls[1]!.resolve({ cursor: "page-2", invocations: [record("inv-1")] });
    await loadMore;

    expect(resource.loadMoreError.value).toMatchObject({
      code: "AGENT_INVOCATION_CURSOR_REPEATED",
      message: "[vitehub] Agent Invocation listing returned a repeated pagination cursor.",
    });
    expect(resource.cursor.value).toBe("page-2");
    scope.stop();
  });

  it("preserves the advanced pagination frontier across polls", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({
      cursor: "page-2",
      invocations: [record("inv-1")],
      remainingStatuses: ["pending", "completed"],
    });
    await settle();

    const firstReplay = resource.loadMore();
    calls[1]!.resolve({
      cursor: "page-3",
      invocations: [record("inv-1")],
      remainingStatuses: ["completed"],
    });
    await settle();
    calls[2]!.resolve({
      cursor: "page-4",
      invocations: [record("inv-1")],
      remainingStatuses: ["completed"],
    });
    await firstReplay;

    const refresh = resource.refresh();
    calls[3]!.resolve({
      cursor: "page-2",
      invocations: [record("inv-1")],
      remainingStatuses: ["pending", "completed"],
    });
    await refresh;
    expect(resource.cursor.value).toBe("page-4");
    expect(resource.remainingStatuses.value).toEqual(["completed"]);

    const next = resource.loadMore();
    expect(calls[4]!.path).toContain("cursor=page-4");
    calls[4]!.resolve({ invocations: [record("inv-0")] });
    await next;
    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual(["inv-1", "inv-0"]);
    scope.stop();
  });

  it("keeps pagination failures separate from first-page refreshes", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2")] });
    await settle();

    const failedPage = resource.loadMore();
    const failure = new Error("Page unavailable");
    calls[1]!.reject(failure);
    await failedPage;
    expect(resource.loadMoreError.value).toBe(failure);
    expect(resource.error.value).toBeNull();

    const refresh = resource.refresh();
    calls[2]!.resolve({ cursor: "page-2", invocations: [record("inv-3"), record("inv-2")] });
    await refresh;
    expect(resource.loadMoreError.value).toBe(failure);

    const retriedPage = resource.loadMore();
    calls[3]!.resolve({ invocations: [record("inv-1")] });
    await retriedPage;
    expect(resource.loadMoreError.value).toBeNull();
    scope.stop();
  });

  it("makes pagination interrupted by a first-page refresh retryable", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2")] });
    await settle();

    const interruptedPage = resource.loadMore();
    const refresh = resource.refresh();
    await interruptedPage;
    expect(resource.loadMoreError.value).toMatchObject({
      code: "AGENT_R0617",
      message: "Loading older Agent Invocations was interrupted.",
    });

    calls[2]!.resolve({ cursor: "page-2", invocations: [record("inv-3"), record("inv-2")] });
    await refresh;
    expect(resource.loadMoreError.value).toBeInstanceOf(Error);
    scope.stop();
  });

  it("discards interrupted pagination errors when the source changes", async () => {
    const { calls, request } = controlledRequester();
    const query = ref({ status: ["running"] });
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query, request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2")] });
    await settle();

    const interruptedPage = resource.loadMore();
    query.value = { status: ["finished"] };
    await settle();
    await interruptedPage;

    expect(resource.loadMoreError.value).toBeNull();
    calls[2]!.resolve({ invocations: [record("inv-3")] });
    await settle();
    expect(resource.loadMoreError.value).toBeNull();
    scope.stop();
  });

  it("reconciles retained pages while filters are active", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({
      query: { status: "running" },
      request,
    }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2"), record("inv-1")] });
    await settle();
    const loadMore = resource.loadMore();
    calls[1]!.resolve({ invocations: [record("inv-0")] });
    await loadMore;

    const refresh = resource.refresh();
    calls[2]!.resolve({ cursor: "page-2", invocations: [record("inv-3"), record("inv-2")] });
    await settle();
    calls[3]!.resolve({ invocation: record("inv-1"), observations: [] });
    await settle();
    calls[4]!.resolve({
      invocation: { ...record("inv-0"), completedAt: "2026-08-22T12:01:00.000Z", status: "completed" },
      observations: [],
    });
    await refresh;

    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual(["inv-3", "inv-2", "inv-1"]);
    expect(calls).toHaveLength(5);
    scope.stop();
  });

  it.each(["summaries", "details", "combined"])("reconciles triggering-person changes using %s", async (mode) => {
    const invocation = (id: string, triggeredBy: unknown = "Alice") => ({
      ...record(id),
      annotations: { triggeredBy },
    });
    let refreshed = false;
    const retained = ["changed", "matching", "removed", "invalid", "case-changed"];
    const updates = [
      invocation("changed", "Bob"),
      invocation("matching", " Alice "),
      { ...record("removed"), annotations: {} },
      invocation("invalid", 42),
      invocation("case-changed", "alice"),
    ];
    const request = vi.fn(async (path: string) => {
      const url = new URL(path, "https://example.test");
      const id = url.pathname.split("/").pop();
      if (id !== "invocations") return { invocation: (id === "first" ? invocation("first") : updates.find(item => item.id === id)), observations: [] };
      if (url.searchParams.has("cursor")) return { invocations: retained.map(id => invocation(id)) };
      return { cursor: "page-2", invocations: [invocation(refreshed ? "new" : "first")] };
    });
    const requestSummaries = vi.fn(async () => ({ invocations: [invocation("first"), ...updates] }));
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({
      immediate: false,
      query: { triggeredBy: " Alice ", ...(mode === "combined" ? { status: "running", search: "trace" } : {}) },
      request,
      ...(mode !== "details" ? { requestSummaries } : {}),
    }))!;
    await resource.refresh();
    await resource.loadMore();
    refreshed = true;
    await resource.refresh();

    expect(resource.invocations.value.map(item => item.id)).toEqual(["new", "first", "matching"]);
    expect(resource.cursor.value).toBeUndefined();
    expect(requestSummaries).toHaveBeenCalledTimes(mode === "summaries" ? 1 : 0);
    scope.stop();
  });

  it("refreshes retained summaries without a filter", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request, requestSummaries: request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2")] });
    await settle();
    const loadMore = resource.loadMore();
    calls[1]!.resolve({ invocations: [record("inv-1")] });
    await loadMore;

    const refresh = resource.refresh();
    calls[2]!.resolve({ cursor: "page-2", invocations: [record("inv-3")] });
    await settle();
    calls[3]!.resolve({
      invocations: [{
        ...record("inv-2"),
        status: "completed",
        updatedAt: "2026-08-22T12:01:00.000Z",
      }, record("inv-1")],
    });
    await refresh;

    expect(resource.invocations.value.map(invocation => ({
      id: invocation.id,
      status: invocation.status,
      updatedAt: invocation.updatedAt,
    }))).toEqual([
      { id: "inv-3", status: "running", updatedAt: "2026-08-22T12:00:00.000Z" },
      { id: "inv-2", status: "completed", updatedAt: "2026-08-22T12:01:00.000Z" },
      { id: "inv-1", status: "running", updatedAt: "2026-08-22T12:00:00.000Z" },
    ]);
    scope.stop();
  });

  it("bounds retained reconciliation work across polls", async () => {
    const request = vi.fn<AgentInvocationRequester>();
    const retained = Array.from({ length: 25 }, (_, index) => record(`inv-${index}`));
    request.mockResolvedValueOnce({ invocations: retained });
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query: { status: "running" }, request }))!;
    await settle();

    request.mockResolvedValueOnce({ invocations: [record("new")] });
    for (const invocation of retained.slice(0, 20)) {
      request.mockResolvedValueOnce({ invocation, observations: [] });
    }
    await resource.refresh();
    expect(request).toHaveBeenCalledTimes(22);

    request.mockResolvedValueOnce({ invocations: [record("newer")] });
    for (const invocation of [...retained.slice(20), ...retained.slice(0, 15)]) {
      request.mockResolvedValueOnce({ invocation, observations: [] });
    }
    await resource.refresh();
    expect(request).toHaveBeenCalledTimes(43);
    scope.stop();
  });

  it("rotates retained reconciliation after a full batch fails", async () => {
    const request = vi.fn<AgentInvocationRequester>();
    const retained = Array.from({ length: 25 }, (_, index) => record(`inv-${index}`));
    request.mockResolvedValueOnce({ invocations: retained });
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query: { status: "running" }, request }))!;
    await settle();

    request.mockResolvedValueOnce({ invocations: [record("new")] });
    for (let index = 0; index < 20; index++) request.mockRejectedValueOnce(new Error("failed"));
    await resource.refresh();

    request.mockResolvedValueOnce({ invocations: [record("newer")] });
    for (const invocation of [...retained.slice(20), ...retained.slice(0, 15)]) {
      request.mockResolvedValueOnce({ invocation, observations: [] });
    }
    await resource.refresh();

    const secondBatchPaths = request.mock.calls.slice(22).map(([path]) => path);
    expect(secondBatchPaths.slice(1, 6)).toEqual(
      retained.slice(19, 24).map(invocation => `/api/invocations/${invocation.id}`),
    );
    scope.stop();
  });

  it("refreshes retained summaries during filtered reconciliation", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query: { search: "inv" }, request }))!;

    calls[0]!.resolve({ invocations: [record("inv-1")] });
    await settle();
    const refresh = resource.refresh();
    calls[1]!.resolve({ invocations: [record("inv-2")] });
    await settle();
    calls[2]!.resolve({
      invocation: {
        ...record("inv-1"),
        completedAt: "2026-08-22T12:01:00.000Z",
        status: "completed",
        updatedAt: "2026-08-22T12:01:00.000Z",
      },
      observations: [],
    });
    await refresh;

    expect(resource.invocations.value).toEqual([
      record("inv-2"),
      expect.objectContaining({ id: "inv-1", status: "completed", updatedAt: "2026-08-22T12:01:00.000Z" }),
    ]);
    scope.stop();
  });

  it("refreshes retained summaries for unfiltered loaded pages", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request, requestSummaries: request }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2")] });
    await settle();
    const loadMore = resource.loadMore();
    calls[1]!.resolve({ invocations: [record("inv-1")] });
    await loadMore;

    const refresh = resource.refresh();
    calls[2]!.resolve({ cursor: "page-2", invocations: [record("inv-3"), record("inv-2")] });
    await settle();
    expect(calls[3]!.path).toContain("id=inv-1");
    calls[3]!.resolve({
      invocations: [{
        ...record("inv-1"),
        completedAt: "2026-08-22T12:01:00.000Z",
        status: "completed",
        updatedAt: "2026-08-22T12:01:00.000Z",
      }],
    });
    await refresh;

    expect(resource.invocations.value).toEqual([
      record("inv-3"),
      record("inv-2"),
      expect.objectContaining({ id: "inv-1", status: "completed" }),
    ]);
    scope.stop();
  });

  it("ignores retained-summary reconciliation from a superseded refresh", async () => {
    const { calls, request } = controlledRequester();
    const summaryCalls: RequestCall[] = [];
    const requestSummaries: AgentInvocationRequester = (path, options) =>
      new Promise<unknown>((resolve, reject) => {
        summaryCalls.push({ options, path, reject, resolve });
      });
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ request, requestSummaries }))!;

    calls[0]!.resolve({ cursor: "page-2", invocations: [record("inv-2")] });
    await settle();
    const loadMore = resource.loadMore();
    calls[1]!.resolve({ invocations: [record("inv-1")] });
    await loadMore;

    const superseded = resource.refresh();
    calls[2]!.resolve({ cursor: "page-2", invocations: [record("inv-3"), record("inv-2")] });
    await settle();
    const current = resource.refresh();
    calls[3]!.resolve({ cursor: "page-2", invocations: [record("inv-4"), record("inv-3")] });
    await settle();

    expect(summaryCalls[0]!.options.signal?.aborted).toBe(true);
    summaryCalls[0]!.resolve({ invocations: [] });
    await superseded;
    summaryCalls[1]!.resolve({ invocations: [record("inv-2"), record("inv-1")] });
    await current;

    expect(resource.invocations.value.map(invocation => invocation.id)).toEqual([
      "inv-4",
      "inv-3",
      "inv-2",
      "inv-1",
    ]);
    scope.stop();
  });

  it("removes first-page records that leave a search filter", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query: { search: "running" }, request }))!;

    calls[0]!.resolve({ invocations: [record("inv-1")] });
    await settle();
    const refresh = resource.refresh();
    calls[1]!.resolve({ invocations: [] });
    await settle();
    calls[2]!.resolve({
      invocation: { ...record("inv-1"), completedAt: "2026-08-22T12:01:00.000Z", status: "completed" },
      observations: [],
    });
    await refresh;

    expect(resource.invocations.value).toEqual([]);
    scope.stop();
  });

  it("excludes observations when reconciling search departures", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query: { search: "running" }, request }))!;

    calls[0]!.resolve({ invocations: [record("inv-1")] });
    await settle();
    const refresh = resource.refresh();
    calls[1]!.resolve({ invocations: [] });
    await settle();
    calls[2]!.resolve({
      invocation: {
        ...record("inv-1"),
        completedAt: "2026-08-22T12:01:00.000Z",
        observations: [{ value: "running" }],
        status: "completed",
      },
      observations: [{ name: "output", sequence: 1, timestamp: "2026-08-22T12:00:30.000Z", type: "run", value: "running" }],
    });
    await refresh;

    expect(resource.invocations.value).toEqual([]);
    scope.stop();
  });

  it("retries failed filtered departure checks", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query: { status: "running" }, request }))!;

    calls[0]!.resolve({ invocations: [record("inv-1")] });
    await settle();
    const firstRefresh = resource.refresh();
    calls[1]!.resolve({ invocations: [] });
    await settle();
    calls[2]!.reject(new Error("temporary failure"));
    await firstRefresh;
    expect(resource.invocations.value).toEqual([record("inv-1")]);

    const secondRefresh = resource.refresh();
    calls[3]!.resolve({ invocations: [] });
    await settle();
    calls[4]!.resolve({
      invocation: { ...record("inv-1"), completedAt: "2026-08-22T12:01:00.000Z", status: "completed" },
      observations: [],
    });
    await secondRefresh;

    expect(resource.invocations.value).toEqual([]);
    expect(calls).toHaveLength(5);
    scope.stop();
  });

  it("removes displaced records that no longer match the status filter", async () => {
    const { calls, request } = controlledRequester();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ query: { status: "running" }, request }))!;

    calls[0]!.resolve({ invocations: [record("inv-1")] });
    await settle();
    const refresh = resource.refresh();
    calls[1]!.resolve({ invocations: [] });
    await settle();
    calls[2]!.resolve({
      invocation: { ...record("inv-1"), completedAt: "2026-08-22T12:01:00.000Z", status: "completed" },
      observations: [],
    });
    await refresh;

    expect(resource.invocations.value).toEqual([]);
    scope.stop();
  });

  it("polls after completion and stop cancels future work", async () => {
    vi.useFakeTimers();
    const requestMock = vi.fn(async () => ({
      cursor: "next",
      invocations: [record("inv-1")],
    }) as AgentInvocationListResult);
    const request: AgentInvocationRequester = (_path, _options) => requestMock();
    const scope = effectScope();
    const resource = scope.run(() => useAgentInvocations({ pollInterval: 100, request }))!;

    await settle();
    expect(requestMock).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(100);
    expect(requestMock).toHaveBeenCalledTimes(2);

    resource.stop();
    await expect(resource.loadMore()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(500);
    expect(requestMock).toHaveBeenCalledTimes(2);
    await expect(resource.refresh()).resolves.toBeUndefined();
    resource.cursor.value = "next";
    await expect(resource.loadMore()).resolves.toBeUndefined();
    expect(requestMock).toHaveBeenCalledTimes(2);
    scope.stop();
  });

  it("supports manual loading without watching reactive inputs", async () => {
    const { calls, request } = controlledRequester();
    const id = ref<string | undefined>("inv-1");
    const scope = effectScope();
    const resource = scope.run(() =>
      useAgentInvocation(id, {
        immediate: false,
        request,
        watch: false,
      }),
    )!;

    expect(calls).toHaveLength(0);
    id.value = "inv-2";
    await nextTick();
    expect(calls).toHaveLength(0);

    const pending = resource.refresh();
    expect(calls[0]!.path).toBe("/api/invocations/inv-2");
    calls[0]!.resolve({
      invocation: record("inv-2"),
      observations: [],
    } satisfies AgentInvocationDetailResult);
    await pending;
    expect(resource.invocation.value?.id).toBe("inv-2");
    scope.stop();
  });

  it("reuses the cached invocation when an append poll omits unchanged summary payloads", async () => {
    const { calls, request } = controlledRequester();
    const id = ref<string | undefined>("inv-1");
    const scope = effectScope();
    const resource = scope.run(() =>
      useAgentInvocation(id, { immediate: false, request }),
    )!;

    const initial = resource.refresh();
    expect(calls[0]!.path).toBe("/api/invocations/inv-1");
    const initialRecord = record("inv-1");
    calls[0]!.resolve({
      invocation: initialRecord,
      observationCursor: "cursor-1",
      observations: [observation(1)],
      summaryCursor: "sum-1|2026-08-23T12:00:00.000Z",
    });
    await initial;
    const cachedSummary = resource.invocation.value;
    const cachedObservations = resource.observations.value;

    const idlePoll = resource.refresh();
    expect(calls[1]!.path).toBe(
      "/api/invocations/inv-1?observationCount=1&observationCursor=cursor-1&summaryCursor=sum-1%7C2026-08-23T12%3A00%3A00.000Z",
    );
    calls[1]!.resolve({
      appendObservations: true,
      observationCursor: "cursor-1",
      observations: [],
      summaryCursor: "sum-1|2026-08-23T12:00:00.000Z",
    });
    await idlePoll;
    expect(resource.invocation.value).toBe(cachedSummary);
    expect(resource.observations.value).toBe(cachedObservations);

    const activePoll = resource.refresh();
    calls[2]!.resolve({
      appendObservations: true,
      invocationUpdatedAt: "2026-08-23T12:00:05.000Z",
      observationCursor: "cursor-2",
      observations: [observation(2)],
      summaryCursor: "sum-1|2026-08-23T12:00:05.000Z",
    });
    await activePoll;
    expect(resource.invocation.value?.updatedAt).toBe("2026-08-23T12:00:05.000Z");
    expect(resource.invocation.value?.id).toBe("inv-1");
    expect(resource.observations.value).toEqual([observation(1), observation(2)]);

    id.value = "inv-2";
    await nextTick();
    expect(calls[3]!.path).toBe("/api/invocations/inv-2");
    calls[3]!.resolve({
      invocation: record("inv-2"),
      observationCursor: "cursor-other",
      observations: [],
      summaryCursor: "sum-2|2026-08-23T12:00:00.000Z",
    });
    await settle();
    expect(resource.invocation.value?.id).toBe("inv-2");
    scope.stop();
  });
});
