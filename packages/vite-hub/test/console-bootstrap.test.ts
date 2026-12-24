import { createMemoryHistory, createRouter } from "vue-router";
import { sessionAgentScope, sessionFilterGroups } from "../src/console/runtime/components/console-session-filters.ts";
import { readFileSync } from "node:fs";

import { useAgentInvocations } from "../../agent/src/invocations-vue";
import {
  refreshCapabilityFilteredInvocations,
  useConsoleSessionBootstrap,
} from "../src/console/runtime/components/console-session-bootstrap";
import { computed, effectScope, nextTick, ref, watch } from "vue";
import { createConsoleInvocationDeletion } from "../src/console/runtime/client/invocation-deletion.ts";
import { describe, expect, it, vi } from "vitest";

const consolePage = readFileSync(
  new URL("../src/console/runtime/components/console-app.vue", import.meta.url),
  "utf8",
);

it("releases bare Agents bootstrap when the newest invocation is unnamed", async () => {
  const scope = effectScope();
  const firstInvocation = ref<{ agentName?: string }>();
  const initialBootstrapPending = ref(true);
  const selectedAgentName = ref<string>();

  scope.run(() => {
    useConsoleSessionBootstrap({
      agentNames: ref([]),
      firstInvocation,
      initialBootstrapPending,
      isLoading: ref(false),
      isUsageRoute: ref(false),
      scheduleRefresh: () => undefined,
      selectedAgentName,
    });
  });

  firstInvocation.value = {};
  await nextTick();

  expect(initialBootstrapPending.value).toBe(false);
  expect(selectedAgentName.value).toBeUndefined();
  scope.stop();
});

it("selects an Invocation returned by the active Capability filter", async () => {
  const routeInvocation = ref<string | undefined>("invocation-a");
  const invocations = ref([{ id: "invocation-a" }]);
  const selectedInvocationId = ref<string>();
  const scope = effectScope();
  let completeRefresh: (() => void) | undefined;

  scope.run(() => {
    watch(
      [routeInvocation, computed(() => invocations.value[0])],
      ([requestedInvocation, firstInvocation]) => {
        selectedInvocationId.value = requestedInvocation || firstInvocation?.id;
      },
      { immediate: true },
    );
  });

  const transition = refreshCapabilityFilteredInvocations({
    navigate: async () => {
      expect(invocations.value).toEqual([]);
      routeInvocation.value = undefined;
      await nextTick();
    },
    refresh: () => {
      invocations.value = [];
      return new Promise<void>((resolve) => {
        completeRefresh = () => {
          invocations.value = [{ id: "invocation-b" }];
          resolve();
        };
      });
    },
  });

  await nextTick();
  expect(selectedInvocationId.value).toBeUndefined();
  completeRefresh?.();
  await transition;
  await nextTick();

  expect(selectedInvocationId.value).toBe("invocation-b");
  expect(routeInvocation.value).toBeUndefined();
  scope.stop();
});

describe.each(["agents-first", "invocations-first"] as const)(
  "Usage-to-Sessions bootstrap (%s)",
  (responseOrder) => {
    it("keeps one Invocation request alive while selecting the Agent", async () => {
      const scope = effectScope();
      const agentNames = ref<string[]>([]);
      const initialBootstrapPending = ref(true);
      const selectedAgentName = ref<string>();
      let refreshQueued = false;
      const requests: Array<{
        path: string;
        resolve: (value: unknown) => void;
        signal: AbortSignal;
      }> = [];

      const list = scope.run(() => {
        const resource = useAgentInvocations({
          immediate: false,
          query: computed(() => ({
            ...(selectedAgentName.value ? { agent: selectedAgentName.value } : {}),
            limit: 10,
          })),
          request: (path, { signal }) =>
            new Promise((resolve) => {
              requests.push({ path, resolve, signal: signal! });
            }),
          watch: false,
        });
        const scheduleRefresh = () => {
          if (refreshQueued) return;
          refreshQueued = true;
          void nextTick(() => {
            refreshQueued = false;
            void resource.refresh();
          });
        };
        useConsoleSessionBootstrap({
          agentNames,
          firstInvocation: computed(() => resource.invocations.value[0]),
          initialBootstrapPending,
          isUsageRoute: ref(false),
          isLoading: resource.isLoading,
          scheduleRefresh,
          selectedAgentName,
        });
        return resource;
      })!;

      const listRequest = list.refresh();
      expect(requests).toHaveLength(1);
      const invocationResponse = {
        invocations: [
          {
            agentName: "alpha",
            createdAt: "2026-09-01T00:00:00.000Z",
            cursor: "cursor-1",
            id: "invocation-1",
            status: "running",
            traceId: "trace-1",
            updatedAt: "2026-09-01T00:00:00.000Z",
          },
        ],
      };

      if (responseOrder === "agents-first") {
        agentNames.value = ["alpha"];
        await nextTick();
        requests[0]!.resolve(invocationResponse);
        await listRequest;
      } else {
        requests[0]!.resolve(invocationResponse);
        await listRequest;
        agentNames.value = ["alpha"];
      }
      await nextTick();

      expect(selectedAgentName.value).toBe("alpha");
      expect(requests).toHaveLength(2);
      expect(requests[0]!.signal.aborted).toBe(false);
      expect(requests[1]!.path).toContain("agent=alpha");
      requests[1]!.resolve(invocationResponse);
      await nextTick();
      scope.stop();
    });
  },
);

it.each([false, true])("clears a deleted route before list changes when refresh fails: %s", async (refreshFails) => {
  const selectedInvocationId = ref<string | undefined>("deleted");
  const route = { name: "vitehub-console-invocation", params: { invocation: "deleted" as string | undefined } };
  const selectedAgentName = ref("agent");
  const routeInvocation = computed(() => route.params.invocation);
  const deletedInvocations = createConsoleInvocationDeletion();
  const list = {
    invocations: ref([{ id: "deleted" }, { id: "remaining" }]),
    refresh: vi.fn(async () => {}),
  };
  list.refresh.mockImplementation(async () => {
    list.invocations.value = [{ id: "deleted" }, { id: "remaining" }];
    if (refreshFails) throw new Error("Refresh failed");
  });
  const closeDetails = vi.fn();
  const router = { replace: vi.fn(async () => { route.params.invocation = undefined; }) };
  const stop = watch(list.invocations, () => {
    expect(route.params.invocation).toBeUndefined();
    if (route.params.invocation) selectedInvocationId.value = route.params.invocation;
  }, { flush: "sync" });
  const source = consolePage.slice(consolePage.indexOf("async function removeDeletedInvocation("), consolePage.indexOf("async function startNewChat("))
    .replace("(id: string): Promise<void>", "(id)");
  const remove = new Function("list", "selectedAgentName", "route", "routeInvocation", "deletedInvocations", "selectedInvocationId", "closeDetails", "router", "resolveConsoleRouteName", "encodeAgentRouteParam", "keptSessionQuery", `${source}; return removeDeletedInvocation;`)(
    list, selectedAgentName, route, routeInvocation, deletedInvocations, selectedInvocationId, closeDetails, router, (_name: unknown, target: string) => target, (name: string) => name, () => ({ capability: "papercuts" }),
  ) as (id: string) => Promise<void>;
  try {
    await expect(remove("deleted")).resolves.toBeUndefined();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({ name: "vitehub-console-agent", params: { agent: "agent" }, query: { capability: "papercuts" } });
    expect(closeDetails).toHaveBeenCalledOnce();
    expect(list.invocations.value).toEqual([{ id: "remaining" }]);
    expect(selectedInvocationId.value).not.toBe("deleted");
    expect(route.params.invocation).toBeUndefined();
    expect(list.refresh).toHaveBeenCalledOnce();
  } finally {
    stop();
  }
});

it("restores session scope on back and forward navigation", async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/agents/:agent", component: {} }] });
  const scope = () => {
    const { params, query } = router.currentRoute.value;
    return sessionAgentScope(String(params.agent), query.scope);
  };
  const travel = (delta: number) => new Promise<void>((resolve) => {
    const remove = router.afterEach(() => { remove(); resolve(); });
    router.go(delta);
  });
  await router.push("/agents/a");
  await router.push("/agents/b");
  await travel(-1);
  expect(scope()).toBe("a");
  await travel(1);
  expect(scope()).toBe("b");
  await router.push("/agents/b?scope=all");
  expect(scope()).toBeUndefined();
  expect(sessionFilterGroups([], []).map(group => group.id)).toEqual(["origin"]);
});

it("keeps a copied invocation link when a late OTLP root changes the Agent", async () => {
  const start = consolePage.indexOf("watch(\n  [selectedAgentName, () => detail.invocation.value");
  const source = consolePage.slice(start, consolePage.indexOf("watch(selectedInvocationId", start));
  const invocation = ref({ id: "otlp_trace", agentName: "demo", origin: "otlp" });
  const selected = ref(invocation.value.id);
  const agent = ref("demo");
  const route = { name: "vitehub-console-invocation", query: { scope: "all", origin: "otlp" } };
  const router = { replace: vi.fn() };
  const scope = effectScope();
  try {
    scope.run(() => new Function("watch", "selectedAgentName", "detail", "isUsageRoute", "selectedInvocationId", "router", "route", "resolveConsoleRouteName", "encodeAgentRouteParam", "keptSessionQuery", "routeAgent", "routeInvocation", source)(
      watch, agent, { invocation }, ref(false), selected, router, route, (_name: unknown, target: string) => target, (name: string) => name, () => route.query, ref("demo"), ref("otlp_trace"),
    ));
    agent.value = "other";
    await nextTick();
    expect(router.replace).not.toHaveBeenCalled();
    agent.value = "demo";
    invocation.value = { ...invocation.value, agentName: "writer" };
    await nextTick();
    expect(selected.value).toBe("otlp_trace");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({ ...route, params: { agent: "writer", invocation: "otlp_trace" } });
  } finally {
    scope.stop();
  }
});
