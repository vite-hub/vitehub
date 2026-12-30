<script lang="ts">
  import "../../core/vitehub.css";
  import "../number-input.css";
  import Minus from "@lucide/svelte/icons/minus";
  import Plus from "@lucide/svelte/icons/plus";
  import { NumberInput as NumberInputPart, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/svelte/number-input";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { NumberInputEmits, NumberInputProps, NumberInputSlots } from "../types.ts";

  type Contract = SvelteProps<NumberInputProps, NumberInputEmits, NumberInputSlots>;

  let { value = $bindable(), defaultValue, onValueChange, min, max, step, placeholder, size = "md", invalid = false, disabled = false, readOnly = false, required = false, name, incrementLabel = "Increase", decrementLabel = "Decrease", "decrement-icon": decrementIcon, "increment-icon": incrementIcon, ...rest }: Contract & Omit<ComponentProps<typeof NumberInputControl>, keyof Contract> = $props();
</script>

<NumberInputPart bind:value defaultValue={defaultValue ?? undefined} {onValueChange} {min} {max} {step} disabled={disabled || undefined} readOnly={readOnly || undefined} required={required || undefined} {name} data-size={size} data-invalid={invalid || undefined}>
  <NumberInputGroup>
    <NumberInputDecrement aria-label={decrementLabel}>{#if decrementIcon}{@render decrementIcon()}{:else}<Minus aria-hidden="true" />{/if}</NumberInputDecrement>
    <NumberInputControl {...rest} {...(invalid ? { "aria-invalid": true } : {})} {placeholder} />
    <NumberInputIncrement aria-label={incrementLabel}>{#if incrementIcon}{@render incrementIcon()}{:else}<Plus aria-hidden="true" />{/if}</NumberInputIncrement>
  </NumberInputGroup>
</NumberInputPart>
