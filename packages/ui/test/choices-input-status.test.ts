// @vitest-environment happy-dom

import { mount } from "@vue/test-utils";
import { defineComponent, h, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import { ChoicesInput, ChoicesInputStatus, type ChoicesInputSource, type ChoicesInputState } from "../src/headless/choices-input.ts";

function status(state: ChoicesInputState) {
  const choices = {
    abort: vi.fn(),
    clear: vi.fn(),
    error: ref<Error>(),
    status: ref<ChoicesInputState>(state),
    submit: vi.fn(async () => {}),
    text: ref(""),
  } satisfies ChoicesInputSource;
  const wrapper = mount(defineComponent({ setup: () => () => h(ChoicesInput, { choices }, () => h(ChoicesInputStatus)) }));
  return wrapper.get('[data-slot="choices-input-status"]').element;
}

const nodeTypes = (element: Element) => Array.from(element.childNodes, (node) => node.nodeType);

describe("ChoicesInputStatus", () => {
  it("renders a comment placeholder, not an empty text node, when the state has no message", () => {
    expect(nodeTypes(status("idle"))).toEqual([Node.COMMENT_NODE]);
    expect(status("error").textContent).toBe("Something went wrong");
  });

  it.each([
    ["thinking", "Thinking"],
    ["ready", "Ready"],
  ] as const)("renders the %s message as text", (state, message) => {
    expect(nodeTypes(status(state))).toEqual([Node.TEXT_NODE]);
    expect(status(state).textContent).toBe(message);
  });
});
