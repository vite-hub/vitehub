<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AttachmentMediaProps, AttachmentMediaSlots } from "../types.ts";

  let { kind = "icon", children, ...rest }: SvelteProps<AttachmentMediaProps, NoEmits, AttachmentMediaSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="attachment-media" data-kind={kind}>{@render children?.()}</div>
