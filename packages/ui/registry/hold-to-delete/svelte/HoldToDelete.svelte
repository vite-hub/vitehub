<script lang="ts">
  import "../../core/vitehub.css";
  import "../hold-to-delete.css";
  import { onMount } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { createHoldToDelete } from "../../../src/motion/hold-to-delete.ts";
  import type { HoldToDelete } from "../../../src/motion/hold-to-delete.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { HoldToDeleteEmits, HoldToDeleteProps, HoldToDeleteSlots, HoldToDeleteStatus } from "../types.ts";

  let { commit, confirm, item, label = "Hold to delete", undoLabel = "Undo", undoFor = 5000, icon, onDelete, onUndo, onError, onChange, ...rest }: SvelteProps<HoldToDeleteProps, HoldToDeleteEmits, HoldToDeleteSlots> & Omit<HTMLAttributes<HTMLButtonElement>, "children"> = $props();

  let root: HTMLButtonElement | undefined = $state();
  let fill: HTMLElement | undefined = $state();
  let content: HTMLElement | undefined = $state();
  let can: HTMLElement | undefined = $state();
  let text: HTMLElement | undefined = $state();
  let status: HoldToDeleteStatus = $state("idle");
  let hold: HoldToDelete | undefined;
  onMount(() => {
    if (!root || !fill || !content || !can || !text) return;
    hold = createHoldToDelete(root, {
      get commit() {
        return commit;
      },
      get confirm() {
        return confirm;
      },
      parts: { fill, content, icon: can, text },
      item: () => item?.(),
      label,
      onDelete: () => onDelete?.(),
      onError: (error) => onError?.({ error }),
      onState: (next) => {
        status = next;
        onChange?.({ status: next });
      },
      onUndo: () => onUndo?.(),
      undoFor,
      undoLabel,
    });
    return () => hold?.destroy();
  });

  export function undo() {
    hold?.undo();
  }
</script>

<button {...rest} bind:this={root} data-slot="hold-to-delete" type="button" data-status={status} data-icon-only={label ? undefined : ""}>
  <span bind:this={fill}></span>
  <span bind:this={content}>
    <span bind:this={can} aria-hidden="true" data-part="icon">
      {#if icon}
        {@render icon()}
      {:else}
        <svg data-part="can" fill="none" height="16" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" viewBox="0 0 24 24" width="16">
          <g data-part="lid"><path d="M3 6h18" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></g>
          <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
        </svg>
      {/if}
    </span>
    <span bind:this={text}></span>
  </span>
</button>
