<script lang="ts">
  import "../../core/vitehub.css";
  import "../attachment.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AttachmentProps, AttachmentSlots } from "../types.ts";

  let { status = "done", size = "md", orientation = "horizontal", children, ...rest }: SvelteProps<AttachmentProps, NoEmits, AttachmentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="attachment" data-status={status} data-size={size} data-orientation={orientation}>{@render children?.()}</div>
