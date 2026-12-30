<script lang="ts">
  import "../../core/vitehub.css";
  import "../skeleton.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SkeletonProps } from "../types.ts";

  let rest: SvelteProps<SkeletonProps> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="skeleton" aria-hidden="true"></div>
