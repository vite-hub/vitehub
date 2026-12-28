<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AgentSessionTitleProps as Props, AgentSessionTitleSlots } from "../types.ts";

  export type AgentSessionTitleProps = SvelteProps<Props, NoEmits, AgentSessionTitleSlots> & Omit<HTMLAttributes<HTMLHeadingElement>, "children">;
</script>

<script lang="ts">
  let { children, ...rest }: AgentSessionTitleProps = $props();
</script>

<h2 {...rest} data-slot="agent-session-title">{@render children?.()}</h2>
