<script lang="ts">
  import Bookmark from "@lucide/svelte/icons/bookmark";
  import Check from "@lucide/svelte/icons/check";
  import { MorphText, MotionList, RollNumber, SwapIcon } from "../../motion/svelte/index.ts";

  let saved = $state(false);
  const files = $derived(saved ? ["index.ts", "app.vue", "saved.md"] : ["index.ts", "app.vue"]);
</script>

<div data-slot="example-motion" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.5rem">
  <button data-slot="example-motion-toggle" type="button" style="display: inline-flex; align-items: center; gap: 0.375rem" onclick={() => (saved = !saved)}>
    <SwapIcon name={saved ? "check" : "bookmark"} enter={saved ? "draw" : undefined}>
      {#snippet children({ name })}
        {#if name === "check"}<Check size={16} />{:else}<Bookmark size={16} />{/if}
      {/snippet}
    </SwapIcon>
    Save
  </button>
  <MorphText text={saved ? "Saved to your list" : "Not saved"} />
  <RollNumber value={saved ? 42 : 41} />
  <MotionList>
    {#snippet render({ props, children })}
      <ul {...props} style="margin: 0; padding-left: 1rem">{@render children()}</ul>
    {/snippet}
    {#each files as file (file)}<li>{file}</li>{/each}
  </MotionList>
</div>
