<script lang="ts">
  import "../../core/vitehub.css";
  import "../prompt-input.css";
  import type { FileUIPart } from "ai";
  import { onDestroy } from "svelte";
  import type { HTMLFormAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { canSubmitPrompt, createPromptFiles, pressAction, promptLabel } from "../core.ts";
  import type { PromptInputEmits, PromptInputProps, PromptInputSlots } from "../types.ts";
  import { setPromptInput } from "./prompt.ts";
  import PromptInputAttach from "./PromptInputAttach.svelte";
  import PromptInputAttachments from "./PromptInputAttachments.svelte";
  import PromptInputSubmit from "./PromptInputSubmit.svelte";
  import PromptInputTextarea from "./PromptInputTextarea.svelte";
  import PromptInputToolbar from "./PromptInputToolbar.svelte";

  let { value = $bindable(), defaultValue = "", files = $bindable(), defaultFiles, status = "ready", accept, single = false, filterFiles, disabled = false, readonly = false, placeholder, submitLabel, onValueChange, onFilesChange, onSubmit, onStop, onRetry, onError, children, ...rest }: SvelteProps<PromptInputProps, PromptInputEmits, PromptInputSlots> & Omit<HTMLFormAttributes, "children" | "onsubmit"> = $props();

  let form = $state<HTMLFormElement>();
  let preparing = $state(false);
  let attaches = 0;
  let attached = $state(false);
  const text = $derived(value ?? defaultValue);
  const currentFiles = $derived(files ?? defaultFiles ?? []);
  const canSubmit = $derived(canSubmitPrompt({ status, disabled, readonly, preparing, text, files: currentFiles }));

  function setFiles(next: readonly FileUIPart[]) {
    files = next;
    onFilesChange?.(next);
  }

  const reader = createPromptFiles({
    disabled: () => disabled,
    single: () => single,
    files: () => currentFiles,
    filterFiles: () => filterFiles,
    setPreparing: (next) => {
      preparing = next;
    },
    setFiles,
    error: (event) => onError?.(event),
  });
  onDestroy(reader.connect());

  setPromptInput({
    get text() { return text; },
    set text(next) {
      value = next;
      onValueChange?.(next);
    },
    get files() { return currentFiles; },
    get status() { return status; },
    get disabled() { return disabled; },
    get readonly() { return readonly; },
    get placeholder() { return placeholder; },
    get accept() { return accept; },
    get single() { return single; },
    get submitLabel() { return submitLabel; },
    get label() { return promptLabel(rest["aria-label"]); },
    get canSubmit() { return canSubmit; },
    get preparing() { return preparing; },
    get takesFiles() { return !disabled && attached; },
    addAttach: () => {
      attached = ++attaches > 0;
      return () => {
        attached = --attaches > 0;
      };
    },
    addFiles: reader.add,
    removeFile: (index) => {
      if (!disabled) setFiles(currentFiles.filter((_, current) => current !== index));
    },
    requestSubmit: () => form?.requestSubmit(),
    press: () => {
      const action = pressAction(status);
      if (action === "stop") onStop?.();
      else if (action === "retry") onRetry?.();
      else form?.requestSubmit();
    },
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (canSubmit) onSubmit?.({ files: currentFiles, text: text.trim() });
  }
</script>

<form {...rest} bind:this={form} data-slot="prompt-input" onsubmit={submit}>
  <div data-focus-frame="" data-slot="prompt-input-group">
    {#if children}
      {@render children({ canSubmit, preparing, status })}
    {:else}
      <PromptInputAttachments />
      <PromptInputTextarea />
      <PromptInputToolbar>
        <PromptInputAttach />
        <PromptInputSubmit />
      </PromptInputToolbar>
    {/if}
  </div>
</form>
