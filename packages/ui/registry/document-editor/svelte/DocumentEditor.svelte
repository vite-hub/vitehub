<script lang="ts">
  import "../../core/vitehub.css";
  import "../document-editor.css";
  import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/svelte/segmented-control";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { DocumentHeader } from "../../document-header/svelte/index.ts";
  import type { DocumentEditorEmits, DocumentEditorProps, DocumentEditorSlots } from "../types.ts";

  let {
    value = $bindable(),
    defaultValue,
    title,
    mode = $bindable(),
    defaultMode = "rich",
    sourceToggle,
    expanded = $bindable(),
    defaultExpanded,
    modeLabel = "Editor",
    richLabel = "Visual",
    sourceLabel = "Markdown",
    onValueChange,
    onModeChange,
    onExpandedChange,
    eyebrow,
    actions,
    properties,
    more,
    toolbar,
    body,
    source,
    children,
    ...rest
  }: Omit<SvelteProps<DocumentEditorProps, DocumentEditorEmits, DocumentEditorSlots>, "title"> & { title?: string | Snippet } & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title" | "defaultValue"> = $props();

  const markdown = $derived(value ?? defaultValue ?? "");
  const currentMode = $derived(mode ?? defaultMode);

  function write(next: string) {
    value = next;
    onValueChange?.(next);
  }

  function chooseMode(next: string | null) {
    if ((next !== "rich" && next !== "source") || next === currentMode) return;
    mode = next;
    onModeChange?.(next);
  }
</script>

<div {...rest} data-slot="document-editor" data-mode={currentMode}>
  {#if title || eyebrow || actions || properties || more}
    <DocumentHeader {title} bind:expanded {defaultExpanded} {onExpandedChange} {eyebrow} {actions} {more} children={properties} />
  {/if}

  {#if toolbar || sourceToggle}
    <div data-slot="document-editor-toolbar">
      {@render toolbar?.({ mode: currentMode })}
      {#if sourceToggle}
        <div data-slot="document-editor-mode">
          <SegmentedControl bind:value={() => currentMode, chooseMode} aria-label={modeLabel}>
            <SegmentedControlIndicator />
            <SegmentedControlItem value="rich">{richLabel}</SegmentedControlItem>
            <SegmentedControlItem value="source">{sourceLabel}</SegmentedControlItem>
          </SegmentedControl>
        </div>
      {/if}
    </div>
  {/if}

  <div data-slot="document-editor-body">
    {#if body}
      {@render body({ mode: currentMode })}
    {:else if currentMode === "source"}
      {#if source}
        {@render source()}
      {:else}
        <textarea value={markdown} oninput={event => write(event.currentTarget.value)} data-slot="document-editor-source" spellcheck="false" aria-label={sourceLabel}></textarea>
      {/if}
    {:else}
      {@render children?.()}
    {/if}
  </div>
</div>
