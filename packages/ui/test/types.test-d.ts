import type { UIMessage } from "ai";
import { expectTypeOf, test } from "vitest";
import { cloneVNode, type VNode } from "vue";
import {
  CodeView,
  FileView,
  FileDiff,
  MultiFileDiff,
  PatchDiff,
  UnresolvedFile,
  createViteHubUI,
  getSingularPatch,
  type CodeViewItem,
  type FileContents,
  type MotionPressMode,
  type ViteHubUIMotionOptions,
  type TraceEventLogEntry,
  type TraceRunProps,
  type TraceRunView,
  type TraceStepView,
} from "../src/index.ts";
import type { ViteHubUIMessage, ViteHubUISession } from "../src/index.ts";
import type { MarkerSlots } from "../src/components/marker.ts";

const file: FileContents = { contents: "export const ready = true\n", name: "ready.ts" };
const fileDiff = getSingularPatch(`--- a/ready.ts
+++ b/ready.ts
@@ -1 +1 @@
-false
+true`);
const codeViewItems: CodeViewItem<unknown>[] = [
  { file, id: "file", type: "file" },
  { fileDiff, id: "diff", type: "diff" },
];

declare const message: ViteHubUIMessage<{ createdAt: string }, { weather: { city: string } }>;
const session: ViteHubUISession<typeof message> = { id: "session-1", messages: [message] };

const traceStep: TraceStepView = {
  events: [],
  id: "step-1",
  name: "Run focused tests",
  startTime: "2026-08-23T09:04:10.000Z",
  status: "completed",
  type: "run",
};
const traceRun: TraceRunView = {
  events: [],
  id: "run-1",
  startTime: "2026-08-23T09:04:10.000Z",
  status: "completed",
  steps: [traceStep],
};

test("types the diff views, chat messages and trace runs", () => {
  expectTypeOf([CodeView, FileView, FileDiff, MultiFileDiff, PatchDiff, UnresolvedFile]).not.toBeAny();
  expectTypeOf(codeViewItems).toEqualTypeOf<CodeViewItem<unknown>[]>();
  expectTypeOf(message).toExtend<UIMessage>();
  expectTypeOf(session).toExtend<ViteHubUISession<typeof message>>();
  expectTypeOf(traceRun).toExtend<TraceRunProps["run"]>();
  expectTypeOf(traceRun.events).toExtend<TraceEventLogEntry[]>();
});

test("types the motion option of createViteHubUI", () => {
  expectTypeOf(createViteHubUI).toBeCallableWith({ motion: { press: "opt-in" } });
  expectTypeOf(createViteHubUI).toBeCallableWith({ motion: false });
  expectTypeOf<NonNullable<ViteHubUIMotionOptions["press"]>>().toEqualTypeOf<MotionPressMode>();
  expectTypeOf<MotionPressMode>().toEqualTypeOf<"buttons" | "opt-in" | "all">();
  // @ts-expect-error A press mode is one of the three names.
  createViteHubUI({ motion: { press: "links" } });
});

test("the Vue Marker render slot receives its content as a VNode", () => {
  const slots: MarkerSlots = { render: ({ children }) => cloneVNode(children) };
  expectTypeOf(slots).toEqualTypeOf<MarkerSlots>();
  expectTypeOf<Parameters<NonNullable<MarkerSlots["render"]>>[0]["children"]>().toEqualTypeOf<VNode>();
});
