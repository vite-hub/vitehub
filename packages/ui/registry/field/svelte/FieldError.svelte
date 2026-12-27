<script lang="ts">
  import { FieldError as FieldErrorPart } from "@ui-sdk/svelte/field";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { FieldErrorSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, FieldErrorSlots> & Omit<ComponentProps<typeof FieldErrorPart>, "children"> = $props();
</script>

<FieldErrorPart {...rest} data-slot="field-error">{@render children?.()}</FieldErrorPart>
