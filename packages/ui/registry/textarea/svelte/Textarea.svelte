<script lang="ts">
  import "../../core/vitehub.css";
  import "../textarea.css";
  import { Textarea as TextareaPart } from "@ui-sdk/svelte/textarea";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TextareaProps } from "../types.ts";

  let { value = $bindable(), invalid = false, disabled = false, ...rest }: SvelteProps<TextareaProps, { "update:modelValue": [value: string] }> & Omit<ComponentProps<typeof TextareaPart>, "value" | "defaultValue" | "onValueChange" | "disabled"> = $props();
</script>

<TextareaPart {...rest} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} bind:value data-slot="textarea" disabled={disabled || undefined} />
