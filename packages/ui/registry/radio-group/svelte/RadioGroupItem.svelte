<script lang="ts">
  import { Radio, RadioIndicator } from "@ui-sdk/svelte/radio";
  import type { Snippet } from "svelte";
  import type { HTMLLabelAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { RadioGroupItemProps, RadioGroupItemSlots } from "../types.ts";

  type Contract = SvelteProps<Omit<RadioGroupItemProps, "description">, NoEmits, Pick<RadioGroupItemSlots, "default">> & { description?: string | Snippet };

  let { value, label, description, disabled, children, ...rest }: Contract & Omit<HTMLLabelAttributes, keyof Contract> = $props();

  const descriptionId = $props.id();
</script>

<label {...rest} data-slot="radio-group-item" data-disabled={disabled || undefined}>
  <Radio {value} {disabled} aria-describedby={description ? descriptionId : undefined}>
    {#snippet render({ props: part, state, children: content })}
      <button {...part} data-slot="radio-group-radio">{@render content?.(state)}</button>
    {/snippet}
    <RadioIndicator>
      {#snippet render({ props: part })}
        <span {...part} data-slot="radio-group-indicator"></span>
      {/snippet}
    </RadioIndicator>
  </Radio>
  <span data-slot="radio-group-text">
    <span data-slot="radio-group-label">{#if children}{@render children()}{:else}{label ?? value}{/if}</span>
    {#if description}
      <span id={descriptionId} data-slot="radio-group-description">{#if typeof description === "string"}{description}{:else}{@render description()}{/if}</span>
    {/if}
  </span>
</label>
