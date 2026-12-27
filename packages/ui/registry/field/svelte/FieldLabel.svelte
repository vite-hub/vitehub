<script lang="ts">
  import { FieldLabel as FieldLabelPart } from "@ui-sdk/svelte/field";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { FieldLabelProps, FieldLabelSlots } from "../types.ts";

  let { label, children, ...rest }: SvelteProps<FieldLabelProps, NoEmits, FieldLabelSlots> & Omit<ComponentProps<typeof FieldLabelPart>, "children"> = $props();
</script>

<FieldLabelPart {...rest} data-slot="field-label">{#if children}{@render children()}{:else}{label}{/if}</FieldLabelPart>
