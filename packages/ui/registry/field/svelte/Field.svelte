<script lang="ts">
  import "../../core/vitehub.css";
  import "../field.css";
  import { Field as FieldPart } from "@ui-sdk/svelte/field";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { FieldProps, FieldSlots } from "../types.ts";

  let { invalid = false, disabled = false, children, ...rest }: SvelteProps<FieldProps, NoEmits, FieldSlots> & Omit<ComponentProps<typeof FieldPart>, "invalid" | "disabled" | "children"> = $props();
</script>

<FieldPart {...rest} data-slot="field" invalid={invalid || undefined} disabled={disabled || undefined}>{@render children?.()}</FieldPart>
