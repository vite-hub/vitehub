<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CodeBlockContentProps, CodeBlockContentSlots } from "../types.ts";

  let { lineNumbers = false, startLine = 1, wrap = false, style, children, ...rest }: SvelteProps<CodeBlockContentProps, never, CodeBlockContentSlots> & Omit<HTMLAttributes<HTMLPreElement>, "children"> = $props();
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<pre {...rest} data-slot="code-block-content" data-focus-inset="" data-numbered={lineNumbers ? "" : undefined} data-wrap={wrap ? "" : undefined} dir="ltr" style:counter-reset={`line ${startLine - 1}`} {style} tabindex="0"><code data-slot="code-block-code">{@render children?.()}</code></pre>
