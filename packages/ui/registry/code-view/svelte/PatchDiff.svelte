<script lang="ts">
  import "../../core/vitehub.css";
  import "../code-view.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { PatchDiffProps, PatchDiffSlots } from "../types.ts";
  import { pierreView } from "./pierre.svelte.ts";

  let { patch, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, children, ...rest }: SvelteProps<PatchDiffProps, never, PatchDiffSlots> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
  let host = $state<HTMLElement>();
  pierreView((core, requestRender) => core.createPierreDiff(requestRender), () => host, () => ({ lineAnnotations, options, patch, scrollToSelectedLines, selectedLines }));
</script>

<diffs-container {...rest} data-slot="patch-diff" bind:this={host}>{@render children?.()}</diffs-container>
