<script lang="ts">
  import "../../core/vitehub.css";
  import "../time-input.css";
  import { TimeInput as TimeInputPart } from "@ui-sdk/svelte/time-input";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TimeInputEmits, TimeInputProps } from "../types.ts";

  type Contract = SvelteProps<TimeInputProps, TimeInputEmits>;

  let { value = $bindable(), size = "md", variant = "outline", invalid = false, disabled = false, readOnly = false, required = false, ...rest }: Contract & Omit<ComponentProps<typeof TimeInputPart>, keyof Contract> = $props();
</script>

<TimeInputPart {...rest} bind:value disabled={disabled || undefined} readOnly={readOnly || undefined} required={required || undefined} data-size={size} data-variant={variant} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} />
