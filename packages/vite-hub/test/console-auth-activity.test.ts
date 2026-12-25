import { nextTick } from "vue";
import { expect, it, vi } from "vitest";
import type { AuthConsoleActivity } from "@vite-hub/auth/console";

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../src/console/runtime/client/auth-management", () => ({ readAuthConsole: mocks.read }));
import Activity from "../src/console/runtime/components/console-auth-activity.vue";
import { memoryRouter, mountHeadless } from "./support/console-harness.ts";

it("keeps cursor filters, resets on a new user and ignores stale responses", async () => {
  const pending: Array<(value: AuthConsoleActivity) => void> = [];
  mocks.read.mockReset().mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const router = await memoryRouter(
    [{ name: "vitehub-console-auth", path: "/auth/:page?", component: {} }],
    "/auth/activity?group=admin&userId=u1",
  );
  const { app, state } = mountHeadless<{
    data?: AuthConsoleActivity;
    page: number;
    loading: boolean;
    next(): void;
    previous(): void;
  }>(Activity, { base: "/manage", enabled: true, revision: 0 }, { plugins: [router] });
  pending[0]!({ enabled: true, events: [], nextCursor: "cursor-a" });
  await vi.waitFor(() => expect(state.loading).toBe(false));
  state.next();
  await vi.waitFor(() => expect(mocks.read.mock.lastCall?.[1]).toEqual({
    activity: { group: "admin", userId: "u1", cursor: "cursor-a", limit: 25 },
  }));
  expect(router.currentRoute.value.query.cursor).toBe("cursor-a");
  await router.replace("/auth/activity?group=agents&userId=u2");
  await nextTick();
  expect(state.page).toBe(0);
  const current = { enabled: true, events: [], nextCursor: "cursor-b" };
  pending[2]!(current);
  await vi.waitFor(() => expect(state.data).toEqual(current));
  pending[1]!({ enabled: true, events: [], nextCursor: "stale" });
  await nextTick();
  expect(state.data).toEqual(current);
  state.next();
  await vi.waitFor(() => expect(pending).toHaveLength(4));
  pending[3]!({ enabled: true, events: [] });
  await vi.waitFor(() => expect(state.loading).toBe(false));
  state.previous();
  await vi.waitFor(() => expect(mocks.read.mock.lastCall?.[1]).toEqual({
    activity: { group: "agents", userId: "u2", cursor: undefined, limit: 25 },
  }));
  app.unmount();
  expect(mocks.read.mock.lastCall?.[2].aborted).toBe(true);
});

it("does not request activity when the event store is disabled", async () => {
  mocks.read.mockReset();
  const router = await memoryRouter([{ path: "/", component: {} }], "/");
  mountHeadless(Activity, { base: "/manage", enabled: false, revision: 0 }, { plugins: [router] });
  expect(mocks.read).not.toHaveBeenCalled();
});
