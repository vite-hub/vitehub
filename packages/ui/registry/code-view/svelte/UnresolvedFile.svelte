<script lang="ts">
  import "../../core/vitehub.css";
  import "../code-view.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { UnresolvedFileProps } from "../types.ts";
  import { pierreView } from "./pierre.svelte.ts";

  let { file, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, ...rest }: SvelteProps<UnresolvedFileProps> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
  let host = $state<HTMLElement>();
  pierreView((core, requestRender) => core.createPierreUnresolvedFile(requestRender), () => host, () => ({ file, lineAnnotations, options, scrollToSelectedLines, selectedLines }));
</script>

<diffs-container {...rest} data-slot="unresolved-file" bind:this={host}></diffs-container>
