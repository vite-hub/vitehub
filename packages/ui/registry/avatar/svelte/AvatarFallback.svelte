<script lang="ts">
  import { AvatarFallback as AvatarFallbackPart } from "@ui-sdk/svelte/avatar";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AvatarFallbackSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, AvatarFallbackSlots> & Omit<ComponentProps<typeof AvatarFallbackPart>, "children"> = $props();
</script>

<AvatarFallbackPart {...rest} data-slot="avatar-fallback">{@render children?.()}</AvatarFallbackPart>
