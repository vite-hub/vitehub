// @vitest-environment happy-dom

import { defineComponent, h } from "vue";
import { describe, expect, it } from "vitest";
import { ChoicesInput, ChoicesInputStatus, type ChoicesInputState } from "../src/headless/choices-input.ts";
import { mountTest } from "./support/dom.ts";
import { createChoicesSource } from "./support/stubs.ts";

function status(state: ChoicesInputState) {
  const choices = createChoicesSource(state);
  const wrapper = mountTest(defineComponent({ setup: () => () => h(ChoicesInput, { choices }, () => h(ChoicesInputStatus)) }));
  return wrapper.get('[data-slot="choices-input-status"]').element;
}

const nodeTypes = (element: Element) => Array.from(element.childNodes, (node) => node.nodeType);

describe("ChoicesInputStatus", () => {
  it("renders a comment placeholder, not an empty text node, when the state has no message", () => {
    expect(nodeTypes(status("idle"))).toEqual([Node.COMMENT_NODE]);
    expect(status("error").textContent).toBe("Search unavailable");
  });

  it.each([
    ["thinking", "Thinking"],
    ["ready", "Ready"],
  ] as const)("renders the %s message as text", (state, message) => {
    expect(nodeTypes(status(state))).toEqual([Node.TEXT_NODE]);
    expect(status(state).textContent).toBe(message);
  });
});
