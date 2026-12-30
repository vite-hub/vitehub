// @vitest-environment happy-dom

import { createCommentsClient } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computed, defineComponent, h } from "vue";
import { useComments, type CommentsState } from "../src/index.ts";
import { commentAuthor as ana, commentSubject as pricing, makeCommentThread } from "./support/comments.ts";
import { mountTest } from "./support/dom.ts";

let rect = { height: 40, left: 100, top: 100, width: 200 };
const zeroRect = { height: 0, left: 0, top: 0, width: 0 };
const toDomRect = (box: typeof rect) => ({ ...box, bottom: box.top + box.height, right: box.left + box.width, toJSON: () => box, x: box.left, y: box.top });

beforeEach(() => {
  rect = { height: 40, left: 100, top: 100, width: 200 };
  document.body.innerHTML = `<main><button id="cta">Buy</button></main>`;
  const target = document.getElementById("cta")!;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return toDomRect(this === target ? rect : zeroRect);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("does not compute or render the thread list again when a scroll moves a pin", async () => {
  const anchor = { kind: "element" as const, selector: "#cta", x: 500, y: 500 };
  const threads = [makeCommentThread(1, { anchor }), makeCommentThread(2, { anchor }), makeCommentThread(3, { anchor, status: "resolved" })];
  const client = createCommentsClient({ transport: createMemoryTransport({ threads, user: ana, users: [ana] }), user: ana });
  const runs = { counts: 0, list: 0, listed: 0, pageThreads: 0, pins: 0, shown: 0 };
  let comments!: CommentsState;

  const List = defineComponent(() => () => {
    runs.list++;
    return h("ul", comments.listed.value.map(thread => h("li", { key: thread.id }, `${thread.n} of ${comments.counts.value.open}`)));
  });
  const Pins = defineComponent(() => () => {
    runs.pins++;
    return h("div", [...comments.positions.value].map(([id, position]) => h("i", { key: id }, position.detached ? "" : `${position.y}`)));
  });
  const wrapper = mountTest(defineComponent({
    setup() {
      comments = useComments({ client, subject: pricing });
      const derived = (name: "counts" | "listed" | "pageThreads" | "shown") => computed(() => {
        runs[name]++;
        return comments[name].value;
      });
      const all = [derived("counts"), derived("listed"), derived("pageThreads"), derived("shown")];
      return () => h("div", [h("output", all.map(entry => String(entry.value && 1)).join("")), h(List), h(Pins)]);
    },
  }), { attachTo: document.body });
  await vi.waitFor(() => expect(client.status).toBe("ready"));
  await flushPromises();
  await vi.waitFor(() => expect(comments.positions.value.size).toBe(2));
  await flushPromises();
  expect(wrapper.findAll("li").map(item => item.text())).toEqual(["1 of 2", "2 of 2"]);

  const before = { ...runs };
  const positions = comments.positions.value;
  rect = { ...rect, top: 400 };
  window.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(comments.positions.value).not.toBe(positions));
  await flushPromises();

  expect(runs.pins).toBe(before.pins + 1);
  expect({ ...runs, pins: 0 }).toEqual({ ...before, pins: 0 });

  comments.filters.resolved = true;
  await flushPromises();
  expect(runs.listed).toBe(before.listed + 1);
});
