<script lang="ts">
  import "../../core/vitehub.css";
  import "../code-view.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MultiFileDiffProps } from "../types.ts";
  import { pierreView } from "./pierre.svelte.ts";

  let { oldFile, newFile, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, ...rest }: SvelteProps<MultiFileDiffProps> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
  let host = $state<HTMLElement>();
  pierreView((core, requestRender) => core.createPierreDiff(requestRender), () => host, () => ({ lineAnnotations, newFile, oldFile, options, scrollToSelectedLines, selectedLines }));
</script>

<diffs-container {...rest} data-slot="multi-file-diff" bind:this={host}></diffs-container>
