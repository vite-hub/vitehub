<script lang="ts">
  import "../../core/vitehub.css";
  import "../code-block.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CodeBlockProps, CodeBlockSlots } from "../types.ts";

  let { size = "md", tone = "neutral", children, ...rest }: SvelteProps<CodeBlockProps, never, CodeBlockSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="code-block" data-size={size} data-tone={tone}>{@render children?.()}</div>
