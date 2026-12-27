<script lang="ts">
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import type { DiffLineAnnotation, FileDiffOptions, SelectedLineRange } from "@vite-hub/ui/diffs/core";
  import { untrack } from "svelte";
  import { PatchDiff } from "../../code-view/svelte/index.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { hasLine } from "../plan.ts";
  import type { ReviewDiffPart } from "../plan.ts";
  import type { ReviewDiffSlots } from "../types.ts";

  interface Props {
    annotations?: DiffLineAnnotation<unknown>[];
    collapseAbove: number;
    noPatchLabel: string;
    onSelect: (range: SelectedLineRange) => void;
    part: ReviewDiffPart;
    selectedLines?: SelectedLineRange | null;
  }

  let { part, annotations, selectedLines, collapseAbove, noPatchLabel, onSelect, "file-header": fileHeader, annotation, chevron }: Props & SvelteProps<object, never, Pick<ReviewDiffSlots, "annotation" | "chevron" | "file-header">> = $props();

  const bodyId = $props.id();
  let open = $state(untrack(() => part.additions + part.deletions <= collapseAbove));
  const shownAnnotations = $derived((annotations ?? []).filter((item) => hasLine(part, item.side, item.lineNumber)));
  const shownSelection = $derived(selectedLines && !hasLine(part, selectedLines.side, selectedLines.start) ? null : selectedLines);
  const options = $derived<FileDiffOptions<unknown, unknown>>(selectedLines === undefined ? { disableFileHeader: true } : { disableFileHeader: true, enableGutterUtility: true, onGutterUtilityClick: (range) => onSelect(range) });
</script>

{#snippet header()}
  {#if part.patch}<span data-slot="review-diff-chevron" aria-hidden="true">{#if chevron}{@render chevron()}{:else}<ChevronRight />{/if}</span>{/if}
  {#if fileHeader}
    {@render fileHeader({ additions: part.additions, deletions: part.deletions, file: part.file })}
  {:else}
    <span data-slot="review-diff-file-path">{part.file.previousPath ? `${part.file.previousPath} → ${part.file.path}` : part.file.path}</span>
    {#if part.file.status}<span data-slot="review-diff-file-status">{part.file.status}</span>{/if}
    {#if part.patch}
      <span data-slot="review-diff-file-stats">
        <span data-slot="review-diff-additions">+{part.additions}</span>
        <span data-slot="review-diff-deletions">−{part.deletions}</span>
      </span>
    {:else}
      <span data-slot="review-diff-file-note">{noPatchLabel}</span>
    {/if}
  {/if}
{/snippet}

<div data-slot="review-diff-file" data-status={part.file.status} data-open={open && part.patch ? "" : undefined}>
  {#if part.patch}
    <button data-slot="review-diff-file-header" type="button" aria-expanded={open} aria-controls={open ? bodyId : undefined} onclick={() => { open = !open; }}>{@render header()}</button>
  {:else}
    <div data-slot="review-diff-file-header">{@render header()}</div>
  {/if}
  {#if part.patch && open}
    <div id={bodyId} data-slot="review-diff-file-body">
      <PatchDiff patch={part.patch} lineAnnotations={shownAnnotations} {options} selectedLines={shownSelection}>
        {#each shownAnnotations as item, index (index)}
          <div {...{ slot: `annotation-${item.side}-${item.lineNumber}` }} data-slot="review-diff-annotation">{@render annotation?.({ annotation: item, file: part.file })}</div>
        {/each}
      </PatchDiff>
    </div>
  {/if}
</div>
