<script lang="ts">
  import "../../core/vitehub.css";
  import "../code-view.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CodeViewProps } from "../types.ts";
  import { pierreView } from "./pierre.svelte.ts";

  let { items, options, scrollToSelectedLines = false, selectedLines, ...rest }: SvelteProps<CodeViewProps> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
  let host = $state<HTMLElement>();
  pierreView((core) => core.createPierreCodeView(), () => host, () => ({ items, options, scrollToSelectedLines, selectedLines }));
</script>

<div {...rest} data-slot="code-view" bind:this={host}></div>
