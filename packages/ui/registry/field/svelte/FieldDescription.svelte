<script lang="ts">
  import { FieldDescription as FieldDescriptionPart } from "@ui-sdk/svelte/field";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { FieldDescriptionSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, FieldDescriptionSlots> & Omit<ComponentProps<typeof FieldDescriptionPart>, "children"> = $props();
</script>

<FieldDescriptionPart {...rest} data-slot="field-description">{@render children?.()}</FieldDescriptionPart>
