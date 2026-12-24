<script lang="ts">
  import "../../core/vitehub.css";
  import "../checkbox.css";
  import Check from "@lucide/svelte/icons/check";
  import Minus from "@lucide/svelte/icons/minus";
  import { Checkbox as CheckboxPart, CheckboxIndicator } from "@ui-sdk/svelte/checkbox";
  import type { ComponentProps, Snippet } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CheckboxProps, CheckboxSlots } from "../types.ts";

  type PartProps = ComponentProps<typeof CheckboxPart>;

  let { checked = $bindable(), label, description, disabled, children, "aria-describedby": describedBy, ...rest }: SvelteProps<Pick<CheckboxProps, "label">, NoEmits, Pick<CheckboxSlots, "default">> & { description?: string | Snippet } & Pick<PartProps, "checked" | "defaultChecked" | "onCheckedChange" | "disabled" | "required" | "name" | "value" | "aria-describedby"> & Omit<PartProps, "children"> = $props();

  const descriptionId = $props.id();
  const labelled = $derived(Boolean(label || children));
</script>

{#snippet control()}
  <CheckboxPart {...rest} bind:checked {disabled} aria-describedby={[describedBy, labelled && description ? descriptionId : undefined].filter(Boolean).join(" ") || undefined}>
    <CheckboxIndicator>
      {#snippet children(state)}
        {#if state.indeterminate}<Minus aria-hidden="true" />{:else}<Check aria-hidden="true" />{/if}
      {/snippet}
    </CheckboxIndicator>
  </CheckboxPart>
{/snippet}

{#if labelled}
  <label data-slot="checkbox-label" data-disabled={disabled || undefined}>
    {@render control()}
    <span data-slot="checkbox-text">
      <span data-slot="checkbox-title">{#if children}{@render children()}{:else}{label}{/if}</span>
      {#if description}
        <span id={descriptionId} data-slot="checkbox-description">{#if typeof description === "string"}{description}{:else}{@render description()}{/if}</span>
      {/if}
    </span>
  </label>
{:else}
  {@render control()}
{/if}
