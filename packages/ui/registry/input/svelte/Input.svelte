<script lang="ts">
  import "../../core/vitehub.css";
  import "../input.css";
  import { Input as InputPart } from "@ui-sdk/svelte/input";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { InputProps } from "../types.ts";

  let { value = $bindable(), size = "md", invalid = false, disabled = false, ...rest }: SvelteProps<InputProps, { "update:modelValue": [value: string] }> & Omit<ComponentProps<typeof InputPart>, "size" | "value" | "defaultValue" | "onValueChange" | "disabled"> = $props();
</script>

<InputPart {...rest} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} bind:value data-slot="input" data-size={size} disabled={disabled || undefined} />
