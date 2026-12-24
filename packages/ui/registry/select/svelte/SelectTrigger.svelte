<script lang="ts">
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { SelectTrigger as SelectTriggerPart } from "@ui-sdk/svelte/select";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SelectTriggerProps, SelectTriggerSlots } from "../types.ts";

  type Contract = SvelteProps<SelectTriggerProps, NoEmits, SelectTriggerSlots>;

  let { size = "md", variant = "outline", invalid = false, icon, children, ...rest }: Contract & Omit<ComponentProps<typeof SelectTriggerPart>, keyof Contract> = $props();
</script>

<SelectTriggerPart {...rest} data-size={size} data-variant={variant} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})}>
  {@render children?.()}
  {#if icon}{@render icon()}{:else}<ChevronDown aria-hidden="true" data-slot="select-trigger-icon" />{/if}
</SelectTriggerPart>
