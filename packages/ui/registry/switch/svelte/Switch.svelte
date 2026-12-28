<script lang="ts">
  import "../../core/vitehub.css";
  import "../switch.css";
  import { Switch as SwitchPart, SwitchThumb } from "@ui-sdk/svelte/switch";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SwitchProps, SwitchSlots } from "../types.ts";

  type PartProps = ComponentProps<typeof SwitchPart>;

  let { checked = $bindable(), label, size = "md", disabled, children, ...rest }: SvelteProps<Pick<SwitchProps, "label" | "size">, NoEmits, SwitchSlots> & Pick<PartProps, "checked" | "defaultChecked" | "onCheckedChange" | "disabled" | "required" | "name" | "value"> & Omit<PartProps, "children"> = $props();
</script>

{#snippet control()}
  <SwitchPart {...rest} bind:checked data-size={size} {disabled}><SwitchThumb /></SwitchPart>
{/snippet}

{#if label || children}
  <label data-slot="switch-label" data-disabled={disabled || undefined}>
    {@render control()}
    <span data-slot="switch-text">{#if children}{@render children()}{:else}{label}{/if}</span>
  </label>
{:else}
  {@render control()}
{/if}
