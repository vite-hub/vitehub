// @vitest-environment happy-dom

import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, effectScope, h, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineEdit, useInlineEdit } from "../src/index.ts";
import type { InlineEditProps } from "../src/index.ts";

type Listeners = {
  "onUpdate:modelValue"?: (value: string) => void;
  onSave?: (event: { value: string }) => void;
  onCancel?: () => void;
  onError?: (event: { error: unknown }) => void;
  class?: string;
};

function mountEdit(props: InlineEditProps & Listeners & { modelValue: string }) {
  const model = ref(props.modelValue);
  const visible = ref(true);
  const wrapper = mount(
    defineComponent(
      () => () =>
        visible.value
          ? h(InlineEdit, {
              ...props,
              modelValue: model.value,
              "onUpdate:modelValue": (value: string) => {
                model.value = value;
                props["onUpdate:modelValue"]?.(value);
              },
            })
          : null,
    ),
    { attachTo: document.body },
  );
  return {
    wrapper,
    model,
    visible,
    field: () => wrapper.get<HTMLInputElement>("[data-slot=inline-edit-field]"),
  };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("InlineEdit", () => {
  it("is a text field that shows the value, named by label, with attributes on the root", () => {
    const { wrapper, field } = mountEdit({
      modelValue: "Launch plan",
      label: "Title",
      class: "title",
    });
    expect(field().element.tagName).toBe("INPUT");
    expect(field().element.value).toBe("Launch plan");
    expect(field().attributes("aria-label")).toBe("Title");
    expect(wrapper.get("[data-slot=inline-edit]").classes()).toContain("title");
    expect(wrapper.get("[data-slot=inline-edit]").attributes("data-status")).toBe("idle");
  });

  it("saves on Enter, trims the value, and updates the model", async () => {
    const save = vi.fn();
    const { field, model } = mountEdit({ modelValue: "Old", save });
    await field().setValue("  New title  ");
    await field().trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(save).toHaveBeenCalledWith("New title");
    expect(model.value).toBe("New title");
    expect(field().element.value).toBe("New title");
  });

  it("saves on blur and skips a save when nothing changed", async () => {
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "Same", save });
    await field().trigger("blur");
    expect(save).not.toHaveBeenCalled();
    await field().setValue("Changed");
    await field().trigger("blur");
    await flushPromises();
    expect(save).toHaveBeenCalledOnce();
  });

  it("puts the saved value back on Escape", async () => {
    const save = vi.fn();
    const onCancel = vi.fn();
    const { field } = mountEdit({ modelValue: "Keep me", save, onCancel });
    await field().setValue("Typo");
    await field().trigger("keydown", { key: "Escape" });
    await field().trigger("blur");
    await flushPromises();
    expect(field().element.value).toBe("Keep me");
    expect(onCancel).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  it("ignores Enter while an input method composes text", async () => {
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "a", save });
    await field().setValue("b");
    await field().trigger("keydown", { key: "Enter", isComposing: true });
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
  });

  it("pauses an existing autosave timer until composition ends", async () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "Old", save, autosave: true });
    await field().setValue("New ");
    await field().trigger("compositionstart");
    field().element.value = "New n";
    await field().trigger("input", { isComposing: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(save).not.toHaveBeenCalled();
    expect(field().element.value).toBe("New n");

    field().element.value = "New 名";
    await field().trigger("compositionend");
    await vi.advanceTimersByTimeAsync(499);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledExactlyOnceWith("New 名");
  });

  it("defers blur saves until composition has finalized", async () => {
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "Old", save });
    await field().trigger("compositionstart");
    field().element.value = "n";
    await field().trigger("input", { isComposing: true });
    await field().trigger("blur");
    expect(save).not.toHaveBeenCalled();
    field().element.value = "名";
    await field().trigger("compositionend");
    expect(save).toHaveBeenCalledExactlyOnceWith("名");
  });

  it("updates the parent model when removed before autosave, then remounts with that value", async () => {
    vi.useFakeTimers();
    const { field, model, visible } = mountEdit({ modelValue: "Old", autosave: true });
    await field().setValue("New");
    visible.value = false;
    await nextTick();
    expect(model.value).toBe("New");
    visible.value = true;
    await nextTick();
    expect(field().element.value).toBe("New");
  });

  it("flushes to an async save callback on removal without emitting a late model update", async () => {
    const pending = Promise.withResolvers<void>();
    const save = vi.fn(() => pending.promise);
    const onSave = vi.fn();
    const { field, model, visible } = mountEdit({ modelValue: "Old", save, onSave });
    await field().setValue("New");
    visible.value = false;
    await nextTick();
    expect(save).toHaveBeenCalledExactlyOnceWith("New");
    pending.resolve();
    await flushPromises();
    expect(model.value).toBe("Old");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows saving, keeps the draft when the save fails, and retries", async () => {
    let fail = true;
    let finish = () => {};
    const save = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () => (fail ? reject(new Error("Server said no")) : resolve());
        }),
    );
    const onError = vi.fn();
    const { wrapper, field, model } = mountEdit({ modelValue: "Old", save, onError });
    const root = () => wrapper.get("[data-slot=inline-edit]");
    await field().setValue("New");
    await field().trigger("keydown", { key: "Enter" });
    expect(root().attributes("data-status")).toBe("saving");
    expect(field().attributes("aria-busy")).toBe("true");
    finish();
    await flushPromises();
    expect(root().attributes("data-status")).toBe("error");
    expect(wrapper.get("[data-slot=inline-edit-error]").text()).toContain("Server said no");
    expect(field().attributes("aria-invalid")).toBe("true");
    expect(field().attributes("aria-describedby")).toBe(
      wrapper.get("[data-slot=inline-edit-error]").attributes("id"),
    );
    expect(field().element.value).toBe("New");
    expect(model.value).toBe("Old");
    expect(onError).toHaveBeenCalledExactlyOnceWith({ error: new Error("Server said no") });
    fail = false;
    await wrapper.get("[data-slot=inline-edit-retry]").trigger("click");
    finish();
    await flushPromises();
    expect(root().attributes("data-status")).toBe("saved");
    expect(model.value).toBe("New");
  });

  it("shows the validate message, keeps focus, and clears it when the text is valid", async () => {
    const save = vi.fn();
    const { wrapper, field } = mountEdit({
      modelValue: "ok",
      save,
      validate: (value) => value.length > 5 && "Too long",
    });
    await field().setValue("much too long");
    await field().trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
    expect(wrapper.get("[data-slot=inline-edit]").attributes("data-status")).toBe("invalid");
    expect(wrapper.get("[data-slot=inline-edit-error]").text()).toBe("Too long");
    expect(wrapper.find("[data-slot=inline-edit-retry]").exists()).toBe(false);
    await field().setValue("short");
    expect(wrapper.find("[data-slot=inline-edit-error]").exists()).toBe(false);
  });

  it("puts the saved value back when a required field is empty", async () => {
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "Title", save, required: true });
    await field().setValue("   ");
    await field().trigger("blur");
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
    expect(field().element.value).toBe("Title");
  });

  it("saves while typing after the autosave pause", async () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "", save, autosave: 300 });
    await field().setValue("H");
    await field().setValue("Hello");
    vi.advanceTimersByTime(299);
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await flushPromises();
    expect(save).toHaveBeenCalledExactlyOnceWith("Hello");
  });

  it("renders a text area for multiline: Enter adds a line, Ctrl or Cmd with Enter saves", async () => {
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "One", save, multiline: true });
    expect(field().element.tagName).toBe("TEXTAREA");
    await field().setValue("One\nTwo");
    await field().trigger("keydown", { key: "Enter" });
    expect(save).not.toHaveBeenCalled();
    await field().trigger("keydown", { key: "Enter", metaKey: true });
    await flushPromises();
    expect(save).toHaveBeenCalledWith("One\nTwo");
  });

  it("with submitOnEnter, Enter saves and Shift with Enter does not", async () => {
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "a", save, multiline: true, submitOnEnter: true });
    await field().setValue("b");
    await field().trigger("keydown", { key: "Enter", shiftKey: true });
    expect(save).not.toHaveBeenCalled();
    await field().trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(save).toHaveBeenCalledWith("b");
  });

  it("takes a new value from outside unless the draft has unsaved edits", async () => {
    const { field, model } = mountEdit({ modelValue: "First" });
    model.value = "From another tab";
    await nextTick();
    await nextTick();
    expect(field().element.value).toBe("From another tab");
    await field().setValue("Mine");
    model.value = "Remote again";
    await nextTick();
    await nextTick();
    expect(field().element.value).toBe("Mine");
  });

  it("does not save in a read-only or disabled field", () => {
    const readonly = mountEdit({ modelValue: "x", readonly: true });
    expect(readonly.field().attributes("readonly")).toBeDefined();
    const disabled = mountEdit({ modelValue: "x", disabled: true });
    expect(disabled.field().attributes("disabled")).toBeDefined();
  });

  it("works without v-model from defaultValue, and emits save", async () => {
    const onSave = vi.fn();
    const wrapper = mount(InlineEdit, {
      props: { defaultValue: "Draft", onSave },
      attachTo: document.body,
    });
    const input = wrapper.get<HTMLInputElement>("[data-slot=inline-edit-field]");
    expect(input.element.value).toBe("Draft");
    await input.setValue("Final");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onSave).toHaveBeenCalledWith({ value: "Final" });
    expect(input.element.value).toBe("Final");
  });

  it("keeps spaces with keepSpaces", async () => {
    const save = vi.fn();
    const { field } = mountEdit({ modelValue: "a", save, keepSpaces: true });
    await field().setValue(" a ");
    await field().trigger("blur");
    await flushPromises();
    expect(save).toHaveBeenCalledWith(" a ");
  });

  it("selects the text on focus with selectOnFocus", async () => {
    const { field } = mountEdit({ modelValue: "Select me", selectOnFocus: true });
    field().element.focus();
    await field().trigger("focus");
    expect(field().element.selectionStart).toBe(0);
    expect(field().element.selectionEnd).toBe("Select me".length);
  });
});

describe("useInlineEdit", () => {
  it("saves the last draft after a save that was running", async () => {
    const saved: string[] = [];
    let release = () => {};
    const scope = effectScope();
    const edit = scope.run(() =>
      useInlineEdit({
        value: "a",
        save: (value) =>
          new Promise<void>((resolve) => {
            saved.push(value);
            release = resolve;
          }),
      }),
    )!;
    edit.draft.value = "b";
    const first = edit.commit();
    edit.draft.value = "c";
    void edit.commit();
    release();
    await first;
    await flushPromises();
    release();
    await flushPromises();
    expect(saved).toEqual(["b", "c"]);
    expect(edit.value.value).toBe("c");
    scope.stop();
  });

  it("saves unsaved edits when its scope ends", async () => {
    const save = vi.fn();
    const scope = effectScope();
    const edit = scope.run(() => useInlineEdit({ value: "a", save }))!;
    edit.draft.value = "b";
    scope.stop();
    await flushPromises();
    expect(save).toHaveBeenCalledWith("b");
  });

  it("reports validation failure for the queued draft even after a successful write", async () => {
    const pending = Promise.withResolvers<void>();
    const save = vi.fn(() => pending.promise);
    const scope = effectScope();
    const edit = scope.run(() =>
      useInlineEdit({ value: "Old", save, validate: (value) => value === "Invalid" && "Invalid" }),
    )!;
    edit.draft.value = "First";
    const first = edit.commit();
    edit.draft.value = "Invalid";
    const second = edit.commit();
    pending.resolve();
    expect(await first).toBe(true);
    expect(await second).toBe(false);
    expect(save).toHaveBeenCalledExactlyOnceWith("First");
    expect(edit.status.value).toBe("invalid");
    edit.cancel();
    scope.stop();
  });

  it("still attempts the queued draft if the first write fails", async () => {
    const pending = Promise.withResolvers<void>();
    const save = vi.fn((value: string) => (value === "First" ? pending.promise : undefined));
    const scope = effectScope();
    const edit = scope.run(() => useInlineEdit({ value: "Old", save }))!;
    edit.draft.value = "First";
    const first = edit.commit();
    edit.draft.value = "Second";
    const second = edit.commit();
    pending.reject(new Error("Write failed"));
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(save.mock.calls).toEqual([["First"], ["Second"]]);
    expect(edit.value.value).toBe("Second");
    scope.stop();
  });

  it("queues the original value when typed again during an autosave", async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<void>();
    const save = vi.fn((value: string) => (value === "New" ? pending.promise : undefined));
    const scope = effectScope();
    const edit = scope.run(() => useInlineEdit({ value: "Old", save, autosave: true }))!;
    edit.draft.value = "New";
    await nextTick();
    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenCalledExactlyOnceWith("New");
    edit.draft.value = "Old";
    expect(edit.dirty.value).toBe(true);
    await nextTick();
    await vi.advanceTimersByTimeAsync(500);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toEqual([["New"], ["Old"]]);
    expect(edit.value.value).toBe("Old");
    scope.stop();
  });

  it("does not write untouched or cancelled padded text on commit or disposal", async () => {
    const save = vi.fn();
    const scope = effectScope();
    const edit = scope.run(() => useInlineEdit({ value: "  Old  ", save }))!;
    expect(edit.dirty.value).toBe(false);
    expect(await edit.commit()).toBe(true);
    expect(edit.draft.value).toBe("  Old  ");
    edit.draft.value = "New";
    edit.cancel();
    scope.stop();
    expect(edit.draft.value).toBe("  Old  ");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps spaces with trim: false", async () => {
    const save = vi.fn();
    const scope = effectScope();
    const edit = scope.run(() => useInlineEdit({ value: "a", save, trim: false }))!;
    edit.draft.value = " a ";
    await edit.commit();
    expect(save).toHaveBeenCalledWith(" a ");
    scope.stop();
  });
});
