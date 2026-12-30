<script lang="ts">
  import "../../core/vitehub.css";
  import "../date-input.css";
  import { DateInput as DateInputPart } from "@ui-sdk/svelte/date-input";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DateInputEmits, DateInputProps } from "../types.ts";

  type Contract = SvelteProps<DateInputProps, DateInputEmits>;

  let { value = $bindable(), size = "md", variant = "outline", invalid = false, disabled = false, readOnly = false, required = false, ...rest }: Contract & Omit<ComponentProps<typeof DateInputPart>, keyof Contract> = $props();
</script>

<DateInputPart {...rest} bind:value disabled={disabled || undefined} readOnly={readOnly || undefined} required={required || undefined} data-size={size} data-variant={variant} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} />
