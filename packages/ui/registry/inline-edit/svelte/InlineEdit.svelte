<script lang="ts">
  import "../../core/vitehub.css";
  import "../inline-edit.css";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import { shake } from "../../../src/motion/helpers/shake.ts";
  import { onMount, untrack } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { announce, prepareAnnouncer } from "../../core/announce.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { createInlineEditCore } from "../core.ts";
  import type { InlineEditEmits, InlineEditProps, InlineEditSlots } from "../types.ts";

  let { value = $bindable(), defaultValue = "", label, multiline, submitOnEnter, placeholder, disabled, readonly, maxlength, save, validate, autosave = false, keepSpaces, required, selectOnFocus, savingLabel = "Saving…", savedLabel = "Saved", errorLabel = "Couldn't save", retryLabel = "Retry", status, onValueChange, onSave, onCancel, onError, ...rest }: SvelteProps<InlineEditProps, InlineEditEmits, InlineEditSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children" | keyof InlineEditProps> = $props();

  const messageId = $props.id();
  let field: HTMLInputElement | HTMLTextAreaElement | undefined = $state();
  let composing = $state(false);
  let uncontrolled = untrack(() => defaultValue);
  let blurred = false;
  let unmounting = false;
  let request = 0;
  const edit = createInlineEditCore({
    value: () => value ?? uncontrolled,
    save: (next) => save?.(next),
    validate: (next) => validate?.(next),
    autosave: () => autosave,
    trim: () => !keepSpaces,
    required: () => required,
    errorLabel: () => errorLabel,
    paused: () => composing,
    onSaved: (next) => {
      if (unmounting) return;
      uncontrolled = next;
      value = next;
      onValueChange?.(next);
      onSave?.({ value: next });
      announce(field, savedLabel);
    },
    onError: (error) => {
      if (!unmounting) onError?.({ error });
    },
    onChange: () => (shown = edit.state()),
  });
  let shown = $state.raw(untrack(() => edit.state()));

  $effect(() => {
    void value;
    untrack(() => edit.sync());
  });
  $effect(() => {
    void composing;
    untrack(() => edit.schedule());
  });
  onMount(() => {
    prepareAnnouncer(field);
    return () => {
      edit.dispose();
      unmounting = true;
    };
  });
  $effect(() => {
    void shown.draft;
    if (CSS.supports("field-sizing", "content") || !multiline || !(field instanceof HTMLTextAreaElement)) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  });

  export async function commit(): Promise<boolean> {
    const ok = await edit.commit();
    if (!ok && field && (shown.status === "invalid" || shown.status === "error")) shake(field);
    return ok;
  }
  export function cancel() {
    request += 1;
    edit.cancel();
    onCancel?.();
  }
  export function focus() {
    field?.focus();
  }
  async function finish() {
    const turn = ++request;
    if ((await commit()) && turn === request && !edit.dirty() && !composing) field?.blur();
  }
  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing || composing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      field?.blur();
      return;
    }
    if (event.key !== "Enter") return;
    const saves = !multiline || (submitOnEnter ? !event.shiftKey : event.metaKey || event.ctrlKey);
    if (!saves) return;
    event.preventDefault();
    void finish();
  }
  function oninput(event: Event) {
    if (!composing && !("isComposing" in event && event.isComposing) && field) edit.setDraft(field.value);
  }
  function onblur() {
    if (composing) {
      blurred = true;
      return;
    }
    if (edit.dirty()) void edit.commit();
  }
  function endComposition() {
    if (!composing || !field) return;
    composing = false;
    edit.setDraft(field.value);
    if (!blurred) return;
    blurred = false;
    onblur();
  }
  function onfocus() {
    blurred = false;
    if (selectOnFocus) field?.select();
  }
  const part = $derived({
    "data-slot": "inline-edit-field",
    "aria-label": label,
    placeholder,
    disabled,
    readonly,
    maxlength,
    "aria-invalid": shown.error ? ("true" as const) : undefined,
    "aria-describedby": shown.error ? messageId : undefined,
    "aria-busy": shown.status === "saving" ? ("true" as const) : undefined,
    oninput,
    "oncompositionstart": () => (composing = true),
    "oncompositionend": endComposition,
    "onchange": endComposition,
    onkeydown,
    onfocus,
    onblur,
  });
  const text = $derived(composing && field ? field.value : shown.draft);
</script>

<span {...rest} data-slot="inline-edit" data-status={shown.status} data-multiline={multiline ? "" : undefined} data-dirty={shown.dirty ? "" : undefined} data-disabled={disabled ? "" : undefined} data-readonly={readonly ? "" : undefined}>
  {#if multiline}<textarea bind:this={field} {...part} value={text} rows={1}></textarea>{:else}<input bind:this={field} {...part} value={text} type="text" />{/if}
  {#if status}
    {@render status({ status: shown.status, error: shown.error, retry: commit })}
  {:else if shown.status === "saving"}
    <span data-slot="inline-edit-status" title={savingLabel}>
      <LoaderCircle data-slot="inline-edit-spinner" aria-hidden="true" />
      <span data-slot="inline-edit-sr">{savingLabel}</span>
    </span>
  {:else if shown.error}
    <span id={messageId} data-slot="inline-edit-error" role="alert">
      {shown.error}
      {#if shown.status === "error"}
        <button type="button" data-slot="inline-edit-retry" onclick={commit}>
          <RefreshCw aria-hidden="true" />
          {retryLabel}
        </button>
      {/if}
    </span>
  {/if}
</span>
