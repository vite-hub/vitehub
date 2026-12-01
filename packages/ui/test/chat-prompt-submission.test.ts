// @vitest-environment happy-dom

import type { ChatStatus, FileUIPart } from "ai";
import UButton from "@nuxt/ui/components/Button.vue";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DefineComponent, h } from "vue";
import * as attachments from "../registry/prompt-input/files.ts";
import { PromptInput as PromptInputSFC, PromptInputAttach, PromptInputSubmit, PromptInputTextarea } from "../src/components/prompt-input.ts";
import type { PromptInputProps } from "../registry/prompt-input/types.ts";

const PromptInput = PromptInputSFC as DefineComponent<PromptInputProps>;

const filePart: FileUIPart = {
  filename: "notes.txt",
  mediaType: "text/plain",
  type: "file",
  url: "data:text/plain,notes",
};

async function renderPrompt(status: ChatStatus = "ready") {
  const wrapper = mount(PromptInput, {
    global: { components: { UButton }, stubs: { UIcon: true } },
    props: { modelValue: "Read these notes", status },
  });
  await flushPromises();
  return wrapper;
}

async function pickFile(wrapper: Awaited<ReturnType<typeof renderPrompt>>) {
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, "files", {
    configurable: true,
    value: [new File(["notes"], "notes.txt", { type: "text/plain" })],
  });
  await input.trigger("change");
}

afterEach(() => vi.restoreAllMocks());

describe("PromptInput submission with Nuxt UI", () => {
  it("blocks custom submit buttons and form submission while read-only, then resumes", async () => {
    const wrapper = mount(PromptInput, {
      attachTo: document.body,
      props: { modelValue: "Sending", readonly: true },
      slots: {
        default: ({ canSubmit }: { canSubmit: boolean }) => [
          h(PromptInputTextarea),
          h("button", { disabled: !canSubmit, type: "submit" }, "Publish"),
        ],
      },
    });

    expect(wrapper.get("button").element.disabled).toBe(true);
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")).toBeUndefined();

    await wrapper.setProps({ readonly: false });
    expect(wrapper.get("button").element.disabled).toBe(false);
    await wrapper.get("button").trigger("click");
    expect(wrapper.emitted("submit")).toEqual([[{ text: "Sending", files: [] }]]);
    wrapper.unmount();
  });

  it("takes no input while disabled, and keeps Stop pressable", async () => {
    const wrapper = mount(PromptInput, {
      global: { components: { UButton }, stubs: { UIcon: true } },
      props: { disabled: true, files: [filePart], modelValue: "Read these notes" },
    });
    await flushPromises();

    expect(wrapper.get("textarea").element.disabled).toBe(true);
    expect(wrapper.get<HTMLInputElement>('input[type="file"]').element.disabled).toBe(true);
    expect(wrapper.get<HTMLButtonElement>('button[aria-label="Add attachment"]').element.disabled).toBe(true);
    expect(wrapper.get<HTMLButtonElement>('button[aria-label="Remove notes.txt"]').element.disabled).toBe(true);
    expect(wrapper.get<HTMLButtonElement>('button[aria-label="Send prompt"]').element.disabled).toBe(true);
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")).toBeUndefined();

    await wrapper.setProps({ status: "error" });
    expect(wrapper.get<HTMLButtonElement>('button[aria-label="Retry prompt"]').element.disabled).toBe(true);

    await wrapper.setProps({ status: "streaming" });
    await wrapper.get('button[aria-label="Stop response"]').trigger("click");
    expect(wrapper.emitted("stop")).toHaveLength(1);

    await wrapper.setProps({ disabled: false, status: "ready" });
    expect(wrapper.get("textarea").element.disabled).toBe(false);
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("submit")).toEqual([[{ text: "Read these notes", files: [filePart] }]]);
    wrapper.unmount();
  });

  it.each(["submitted", "streaming", "error"] satisfies ChatStatus[])(
    "keeps Enter and form submission inert in the %s state without losing the draft",
    async (status) => {
      const wrapper = await renderPrompt(status);
      await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
      await wrapper.get("form").trigger("submit");
      expect(wrapper.emitted("submit")).toBeUndefined();
      expect(wrapper.get("textarea").element.value).toBe("Read these notes");

      const event = status === "error" ? "retry" : "stop";
      const label = status === "error" ? "Retry prompt" : "Stop response";
      await wrapper.get(`button[aria-label="${label}"]`).trigger("click");
      expect(wrapper.emitted(event)).toHaveLength(1);

      await wrapper.setProps({ status: "ready" });
      await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
      expect(wrapper.emitted("submit")).toEqual([[{ text: "Read these notes", files: [] }]]);
      wrapper.unmount();
    },
  );

  it("keeps IME composition and Shift+Enter out of submission", async () => {
    const wrapper = await renderPrompt();
    await wrapper.get("textarea").trigger("keydown", { key: "Enter", isComposing: true });
    await wrapper.get("textarea").trigger("keydown", { key: "Enter", shiftKey: true });
    expect(wrapper.emitted("submit")).toBeUndefined();
    wrapper.unmount();
  });

  it.each([
    ["(pointer: fine)", "send"],
    ["(pointer: coarse)", "enter"],
  ])("labels the on-screen Enter key for %s as %s", async (primary, hint) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === primary }));
    const wrapper = await renderPrompt();
    expect(wrapper.get("textarea").attributes("enterkeyhint")).toBe(hint);
    wrapper.unmount();
    vi.unstubAllGlobals();
  });

  it.each([
    ["sends on a device with a fine pointer", "(pointer: fine)", true],
    ["adds a line on a touch-only device", "(pointer: coarse)", false],
  ])("Enter %s", async (_label, primary, sends) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === primary }));
    const wrapper = await renderPrompt();
    const event = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
    wrapper.get("textarea").element.dispatchEvent(event);
    await flushPromises();
    expect(event.defaultPrevented).toBe(sends);
    expect(wrapper.emitted("submit") !== undefined).toBe(sends);
    wrapper.unmount();
    vi.unstubAllGlobals();
  });

  it.each([
    ["Ctrl+Enter", { ctrlKey: true }],
    ["Meta+Enter", { metaKey: true }],
    ["Alt+Enter", { altKey: true }],
  ])("keeps %s out of submission", async (_label, modifiers) => {
    const wrapper = await renderPrompt();
    await wrapper.get("textarea").trigger("keydown", { key: "Enter", ...modifiers });
    expect(wrapper.emitted("submit")).toBeUndefined();
    wrapper.unmount();
  });

  it("supports attachment-only submission through the real Nuxt UI guard", async () => {
    const wrapper = await renderPrompt();
    await wrapper.setProps({ modelValue: "", files: [filePart] });
    expect(wrapper.get('button[aria-label="Send prompt"]').attributes("disabled")).toBeUndefined();
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")).toEqual([
      [{ text: "", files: [filePart] }],
      [{ text: "", files: [filePart] }],
    ]);
    wrapper.unmount();
  });

  it("waits for all concurrent attachment batches before allowing submission", async () => {
    const first = Promise.withResolvers<FileUIPart>();
    const second = Promise.withResolvers<FileUIPart>();
    vi.spyOn(attachments, "fileToUIPart")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const wrapper = await renderPrompt();
    await pickFile(wrapper);
    await pickFile(wrapper);

    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")).toBeUndefined();
    expect(wrapper.get('button[aria-label="Send prompt"]').attributes("disabled")).toBeDefined();

    const secondFile = { ...filePart, filename: "second.txt" };
    first.resolve(filePart);
    second.resolve(secondFile);
    await flushPromises();
    const files = [filePart, secondFile];
    expect(wrapper.emitted("update:files")).toEqual([[files]]);
    await wrapper.setProps({ files });

    expect(wrapper.get('button[aria-label="Send prompt"]').attributes("disabled")).toBeUndefined();
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")).toEqual([[{ text: "Read these notes", files }]]);
    wrapper.unmount();
  });

  it("restores submission after a read fails and preserves the draft and existing files", async () => {
    const pending = Promise.withResolvers<FileUIPart>();
    vi.spyOn(attachments, "fileToUIPart").mockReturnValue(pending.promise);
    const wrapper = await renderPrompt();
    await wrapper.setProps({ files: [filePart] });
    await pickFile(wrapper);
    const error = new Error("File read failed");
    pending.reject(error);
    await flushPromises();

    expect(wrapper.emitted("error")).toEqual([[{ error }]]);
    expect(wrapper.emitted("update:files")).toBeUndefined();
    expect(wrapper.get('button[aria-label="Send prompt"]').attributes("disabled")).toBeUndefined();
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("submit")).toEqual([[{ text: "Read these notes", files: [filePart] }]]);
    wrapper.unmount();
  });

  it("keeps the custom submit icon mounted while a file is preparing", async () => {
    const pending = Promise.withResolvers<FileUIPart>();
    vi.spyOn(attachments, "fileToUIPart").mockReturnValue(pending.promise);
    const wrapper = mount(PromptInput, {
      props: { modelValue: "Read these notes" },
      slots: {
        default: () => [
          h(PromptInputAttach),
          h(PromptInputSubmit, {}, { default: ({ preparing }: { preparing: boolean }) => h("span", preparing ? "Preparing" : "Send") }),
        ],
      },
    });
    const button = wrapper.get('button[aria-label="Send prompt"]');
    expect(button.text()).toBe("Send");

    await pickFile(wrapper);
    expect(button.text()).toBe("Preparing");
    expect(button.element).toHaveProperty("disabled", true);

    pending.resolve(filePart);
    await flushPromises();
    expect(button.text()).toBe("Send");
    expect(button.element).toHaveProperty("disabled", false);
    wrapper.unmount();
  });

  it.each(["streaming", "error"] satisfies ChatStatus[])(
    "keeps the %s action available during attachment preparation",
    async (status) => {
      const pending = Promise.withResolvers<FileUIPart>();
      vi.spyOn(attachments, "fileToUIPart").mockReturnValue(pending.promise);
      const wrapper = await renderPrompt(status);
      await pickFile(wrapper);
      const label = status === "error" ? "Retry prompt" : "Stop response";
      const button = wrapper.get(`button[aria-label="${label}"]`);
      expect(button.attributes("disabled")).toBeUndefined();
      await button.trigger("click");
      expect(wrapper.emitted(status === "error" ? "retry" : "stop")).toHaveLength(1);
      pending.resolve(filePart);
      await flushPromises();
      wrapper.unmount();
    },
  );

  it.each(["resolve", "reject"] as const)("does not emit after unmount when a file read settles via %s", async (result) => {
    const pending = Promise.withResolvers<FileUIPart>();
    vi.spyOn(attachments, "fileToUIPart").mockReturnValue(pending.promise);
    const wrapper = await renderPrompt();
    await pickFile(wrapper);
    wrapper.unmount();
    if (result === "resolve") pending.resolve(filePart);
    else pending.reject(new Error("File read failed"));
    await flushPromises();
    expect(wrapper.emitted("update:files")).toBeUndefined();
    expect(wrapper.emitted("error")).toBeUndefined();
  });
});
