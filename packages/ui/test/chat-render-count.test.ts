// @vitest-environment happy-dom

import type { ChatStatus, UIMessage } from "ai";
import { beforeEach, expect, it } from "vitest";
import type { DefineComponent } from "vue";
import ChatRenderCount from "./fixtures/ChatRenderCount.vue";
import ChatRenderCountDirect from "./fixtures/ChatRenderCountDirect.vue";
import ChatRenderCountStable from "./fixtures/ChatRenderCountStable.vue";
import { mountTest, stubResizeObserver } from "./support/dom.ts";

interface Props { draft: string; label: string; messages: UIMessage[]; showLeading?: boolean; status: ChatStatus }

const size = 40;
const text = (id: string, value: string): UIMessage => ({ id, parts: [{ text: value, type: "text" }], role: id.startsWith("u") ? "user" : "assistant" });
const history = () => Array.from({ length: size }, (_, index) => text(`${index % 2 ? "a" : "u"}${index}`, `Message ${index}`));

function mountChat(fixture: unknown) {
  const updated = new Set<string>();
  const messages = history();
  const wrapper = mountTest(fixture as DefineComponent<Props>, {
    global: { mixins: [{ updated() { if (this.$options.name === "ChatMessage") updated.add((this.$props as { message: UIMessage }).message.id); } }] },
    props: { draft: "", label: "v1", messages, status: "ready" },
  });
  const since = async (change: Partial<Props>) => {
    updated.clear();
    await wrapper.setProps(change);
    return [...updated].sort();
  };
  return { messages, since, wrapper };
}

beforeEach(() => stubResizeObserver());

it("renders only the message that changed", async () => {
  const { messages, since, wrapper } = mountChat(ChatRenderCountStable);

  expect(await since({ draft: "typed" })).toEqual([]);

  const question = text("u-new", "Why?");
  expect(await since({ messages: [...messages, question], status: "submitted" })).toEqual([]);
  const streamed = [...messages, question, text("a-new", "Be")];
  expect(await since({ messages: streamed, status: "streaming" })).not.toContain("a3");
  const grown = [...streamed.slice(0, -1), text("a-new", "Because")];
  expect(await since({ messages: grown })).toEqual(["a-new"]);
  expect(wrapper.get("#a-new").text()).toContain("Because");

  const edited = [...grown];
  edited[3] = text("a3", "Edited");
  expect(await since({ messages: edited })).toEqual(["a3"]);
  expect(wrapper.get("#a3").text()).toContain("Edited");

  expect(await since({ status: "ready" })).toEqual(["a-new"]);

  await since({ label: "v2" });
  expect(wrapper.get("#a3 [data-test=actions]").text()).toBe("v2 a3");
});

it("renders every message when the change reaches every message", async () => {
  const { messages, since, wrapper } = mountChat(ChatRenderCount);
  const labels = () => wrapper.findAll("[data-test=actions]").map((node) => node.text());

  await since({ label: "v2" });
  expect(labels()).toEqual(messages.map((message) => `v2 ${message.id}`));

  expect(await since({ messages: messages.map((message) => ({ ...message })) })).toHaveLength(size);

  expect(wrapper.findAll("[data-test=leading]")).toHaveLength(0);
  await wrapper.setProps({ showLeading: true });
  expect(wrapper.findAll("[data-test=leading]")).toHaveLength(size);
  await wrapper.setProps({ showLeading: false });
  expect(wrapper.findAll("[data-test=leading]")).toHaveLength(0);
});

it("updates every message when only the app state that its slot reads changes", async () => {
  const { messages, since, wrapper } = mountChat(ChatRenderCountDirect);
  const texts = (slot: string) => wrapper.findAll(`[data-test=${slot}]`).map((node) => node.text());

  expect(await since({ draft: "typed" })).toEqual([]);

  await since({ label: "v2" });
  expect(texts("actions")).toEqual(messages.map((message) => `v2 ${message.id}`));
  expect(texts("message")).toEqual(messages.map((message, index) => `v2 ${index} ${message.id}`));

  await since({ messages: messages.slice(1) });
  expect(texts("message")).toEqual(messages.slice(1).map((message, index) => `v2 ${index} ${message.id}`));
});
