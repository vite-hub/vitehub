<script lang="ts">
  import "../../core/vitehub.css";
  import "../code-view.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { FileDiffProps } from "../types.ts";
  import { pierreView } from "./pierre.svelte.ts";

  let { fileDiff, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, ...rest }: SvelteProps<FileDiffProps> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
  let host = $state<HTMLElement>();
  pierreView((core, requestRender) => core.createPierreDiff(requestRender), () => host, () => ({ fileDiff, lineAnnotations, options, scrollToSelectedLines, selectedLines }));
</script>

<diffs-container {...rest} data-slot="file-diff" bind:this={host}></diffs-container>
