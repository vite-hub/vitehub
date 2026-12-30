<script lang="ts">
  import "../../core/vitehub.css";
  import "../review-diff.css";
  import type { SelectedLineRange } from "@vite-hub/ui/diffs/core";
  import { untrack } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { planReviewDiff } from "../plan.ts";
  import type { ReviewDiffEmits, ReviewDiffProps, ReviewDiffSlots } from "../types.ts";
  import ReviewDiffItem from "./ReviewDiffItem.svelte";

  let { files, groups, annotations, selectedLines = $bindable(), defaultSelectedLines, collapseAbove = 400, otherLabel = "Other changes", noPatchLabel = "No diff to show for this file.", onSelectedLinesChange, "group-header": groupHeader, "file-header": fileHeader, annotation, chevron, ...rest }: SvelteProps<ReviewDiffProps, ReviewDiffEmits, ReviewDiffSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();

  const sections = $derived(planReviewDiff(files, groups, otherLabel));
  let ownLines = $state.raw(untrack(() => defaultSelectedLines));
  const lines = $derived(selectedLines ?? ownLines);

  function select(path: string, range: SelectedLineRange) {
    ownLines = { ...lines, [path]: range };
    selectedLines = ownLines;
    onSelectedLinesChange?.(ownLines);
  }
</script>

{#snippet items(section: (typeof sections)[number])}
  {#each section.parts as part (part.key)}
    <ReviewDiffItem
      {part}
      annotations={annotations?.[part.file.path]}
      selectedLines={lines && (lines[part.file.path] ?? null)}
      {collapseAbove}
      {noPatchLabel}
      onSelect={(range) => select(part.file.path, range)}
      file-header={fileHeader}
      {annotation}
      {chevron}
    />
  {/each}
{/snippet}

<div {...rest} data-slot="review-diff">
  {#each sections as section, index (index)}
    {#if section.group}
      <section data-slot="review-diff-group">
        <header data-slot="review-diff-group-header">
          <h3 data-slot="review-diff-group-title">{#if groupHeader}{@render groupHeader({ group: section.group })}{:else}{section.group.title}{/if}</h3>
          {#if section.group.summary}<p data-slot="review-diff-group-summary">{section.group.summary}</p>{/if}
        </header>
        {@render items(section)}
      </section>
    {:else}
      <div data-slot="review-diff-group">{@render items(section)}</div>
    {/if}
  {/each}
</div>
