// @vitest-environment happy-dom

import type { ChatStatus } from "ai";
import { flushPromises, mount } from "@vue/test-utils";
import { type DefineComponent, defineComponent, effectScope, h } from "vue";
import { describe, expect, it, vi } from "vitest";
import { PromptInput as PromptInputSFC, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "../src/components/prompt-input.ts";
import type { PromptInputProps } from "../registry/prompt-input/types.ts";
import { ChatSession, type ChatSessionValue } from "../src/components/chat-session.ts";
import { nextPromptFiles } from "../src/internal/prompt-files.ts";
import { useAgentAttachments } from "../src/composables/attachments.ts";

const PromptInput = PromptInputSFC as DefineComponent<PromptInputProps>;

describe("ChatSession", () => {
  it("keeps session header and footer slots out of message rendering", () => {
    const session = {
      id: "session-1",
      messages: [{ id: "message-1", parts: [{ text: "Hello", type: "text" as const }], role: "assistant" as const }],
      title: "Session",
    };
    const wrapper = mount(ChatSession, {
      global,
      props: { session },
      slots: {
        header: ({ session: value }: { session: ChatSessionValue }) => h("div", { class: "session-header" }, value.title),
      },
    });

    expect(wrapper.findAll(".session-header")).toHaveLength(1);
    expect(wrapper.text()).toContain("Session");
    wrapper.unmount();
  });
});

const ButtonStub = defineComponent({
  setup(_props, { attrs, slots }) {
    return () => h("button", { ...attrs, type: "button" }, slots.default?.());
  },
});

const global = {
  stubs: {
    ViteHubButton: ButtonStub,
    ViteHubIcon: defineComponent({ setup: () => () => h("span") }),
    ViteHubModal: defineComponent({ setup: (_, { slots }) => () => slots.default?.() }),
  },
};
const submitButton = '[data-slot="prompt-input-toolbar"] > button:last-child';

describe("PromptInput", () => {
  it("renders its children in place of the default parts", () => {
    const wrapper = mount(PromptInput, {
      global,
      slots: {
        default: () => [
          h(PromptInputTextarea),
          h(PromptInputToolbar, () => [h("span", { class: "profile" }, "Profile"), h(PromptInputSubmit)]),
        ],
      },
    });

    expect(wrapper.get('[data-slot="prompt-input-toolbar"] > .profile').text()).toBe("Profile");
    expect(wrapper.get(submitButton).attributes("aria-label")).toBe("Send prompt");
    expect(wrapper.find('[data-slot="prompt-input-attach"]').exists()).toBe(false);
  });

  it("names the composer and keeps the programmatic picker out of the tab order", () => {
    const wrapper = mount(PromptInput, { global });

    expect(wrapper.get("textarea").attributes("aria-label")).toBe("Message");
    expect(wrapper.get('input[type="file"]').attributes()).toMatchObject({
      "aria-label": "Add attachment",
      tabindex: "-1",
    });
    expect(wrapper.get('[data-slot="prompt-input-toolbar"] > button:first-of-type').attributes("aria-label")).toBe("Add attachment");
    expect(wrapper.get(submitButton).attributes("aria-label")).toBe("Send prompt");
  });

  it("adds pasted images to the controlled files", async () => {
    const wrapper = mount(PromptInput, { global });
    const image = new File(["image"], "clipboard.png", { type: "image/png" });

    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { files: [image], getData: () => "clipboard image" },
    });
    wrapper.get("textarea").element.dispatchEvent(event);
    await vi.waitFor(() => expect(wrapper.emitted("update:files")).toHaveLength(1));

    expect(event.defaultPrevented).toBe(true);
    expect(wrapper.emitted("update:files")?.at(-1)?.[0]).toEqual([
      {
        filename: "clipboard.png",
        mediaType: "image/png",
        type: "file",
        url: "data:image/png;base64,aW1hZ2U=",
      },
    ]);
  });

  it("renders a text-only prompt without the attach part", async () => {
    const wrapper = mount(PromptInput, {
      global,
      slots: { default: () => [h(PromptInputTextarea), h(PromptInputToolbar, () => h(PromptInputSubmit))] },
    });
    const image = new File(["image"], "clipboard.png", { type: "image/png" });

    expect(wrapper.find('input[type="file"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Add attachment"]').exists()).toBe(false);

    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { files: [image], getData: () => "" },
    });
    wrapper.get("textarea").element.dispatchEvent(event);
    await flushPromises();

    expect(event.defaultPrevented).toBe(false);
    expect(wrapper.emitted("update:files")).toBeUndefined();
  });

  it("leaves generic clipboard files alone when text is present", async () => {
    const wrapper = mount(PromptInput, { global });
    const document = new File(["notes"], "notes.txt", { type: "text/plain" });

    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { files: [document], getData: () => "keep this text" },
    });
    wrapper.get("textarea").element.dispatchEvent(event);
    await flushPromises();

    expect(event.defaultPrevented).toBe(false);
    expect(wrapper.emitted("update:files")).toBeUndefined();
  });

  it("filters picker and pasted files before conversion", async () => {
    const filterFiles = vi.fn((): File[] => []);
    const wrapper = mount(PromptInput, { global, props: { filterFiles } });
    const picked = new File(["picked"], "picked.png", { type: "image/png" });
    const pasted = new File(["pasted"], "pasted.png", { type: "image/png" });
    const input = wrapper.get('input[type="file"]');
    Object.defineProperty(input.element, "files", { configurable: true, value: [picked] });

    await input.trigger("change");
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { files: [pasted], getData: () => "keep this text" },
    });
    wrapper.get("textarea").element.dispatchEvent(event);
    await flushPromises();

    expect(filterFiles.mock.calls).toEqual([[[picked]], [[pasted]]]);
    expect(event.defaultPrevented).toBe(false);
    expect(wrapper.emitted("update:files")).toBeUndefined();
  });

  it("reports attachment preparation errors", async () => {
    const error = new Error("could not prepare attachment");
    const wrapper = mount(PromptInput, {
      global,
      props: {
        filterFiles: () => {
          throw error;
        },
      },
    });
    const input = wrapper.get('input[type="file"]');
    Object.defineProperty(input.element, "files", {
      configurable: true,
      value: [new File(["image"], "broken.png", { type: "image/png" })],
    });

    await input.trigger("change");
    await flushPromises();

    expect(wrapper.emitted("error")).toEqual([[{ error }]]);
  });

  it("previews image attachments above the editor with a separate remove control", async () => {
    const wrapper = mount(PromptInput, {
      global,
      props: {
        files: [
          {
            filename: "preview.png",
            mediaType: "image/png",
            type: "file",
            url: "data:image/png;base64,aW1hZ2U=",
          },
        ],
      },
    });

    expect(wrapper.get('[data-slot="attachment-media"][data-kind="image"] img').attributes()).toMatchObject({
      alt: "preview.png",
      src: "data:image/png;base64,aW1hZ2U=",
    });
    expect(wrapper.find("button button").exists()).toBe(false);
    await wrapper.get('[aria-label="Remove preview.png"]').trigger("click");
    expect(wrapper.emitted("update:files")).toEqual([[[]]]);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it.each([
    ["ready", "Send prompt", undefined],
    ["submitted", "Stop response", "stop"],
    ["streaming", "Stop response", "stop"],
    ["error", "Retry prompt", "retry"],
  ] satisfies readonly [ChatStatus, string, "retry" | "stop" | undefined][])(
    "names and handles the %s submit state",
    async (status, label, emitted) => {
      const wrapper = mount(PromptInput, { global, props: { status } });
      const submit = wrapper.get(submitButton);

      expect(submit.attributes("aria-label")).toBe(label);
      await submit.trigger("click");
      if (emitted) expect(wrapper.emitted(emitted)).toHaveLength(1);
      else expect(wrapper.emitted("stop")).toBeUndefined();
    },
  );

  it("accepts multiple attachments by default", () => {
    const scope = effectScope();
    const attachments = scope.run(() => useAgentAttachments());
    if (!attachments) throw new Error("Expected attachment state.");
    attachments.add([
      new File(["first"], "first.txt", { type: "text/plain" }),
      new File(["second"], "second.txt", { type: "text/plain" }),
    ]);

    expect(attachments.inputProps.value.multiple).toBe(true);
    expect(attachments.files.value.map(({ file }) => file.name)).toEqual(["first.txt", "second.txt"]);
    scope.stop();
  });

  it("replaces the controlled attachment when the prompt takes a single file", () => {
    const oldFile = { filename: "old.txt", mediaType: "text/plain", type: "file" as const, url: "data:,old" };
    const newFile = { filename: "new.txt", mediaType: "text/plain", type: "file" as const, url: "data:,new" };

    expect(nextPromptFiles([oldFile], [newFile], true)).toEqual([newFile]);
  });

  it("softens the send button until there is something to send", async () => {
    const wrapper = mount(PromptInput, { global });
    expect(wrapper.get(submitButton).attributes("data-variant")).toBe("soft");

    await wrapper.setProps({ modelValue: "Ship it" });
    expect(wrapper.get(submitButton).attributes("data-variant")).toBe("solid");
  });

  it("keeps empty prompts without attachments inert", async () => {
    const wrapper = mount(PromptInput, { global });

    await wrapper.find("form").trigger("submit");
    await wrapper.find("textarea").trigger("keydown", { key: "Enter" });

    expect(wrapper.emitted("submit")).toBeUndefined();
  });
});
