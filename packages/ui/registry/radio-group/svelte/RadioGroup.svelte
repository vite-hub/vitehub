<script lang="ts">
  import "../../core/vitehub.css";
  import "../radio-group.css";
  import { RadioGroup as RadioGroupPart } from "@ui-sdk/svelte/radio";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import RadioGroupItem from "./RadioGroupItem.svelte";
  import type { RadioGroupEmits, RadioGroupProps, RadioGroupSlots } from "../types.ts";

  type Contract = SvelteProps<RadioGroupProps, RadioGroupEmits, RadioGroupSlots>;

  let { value = $bindable(), items, orientation = "vertical", variant = "ghost", loop = true, children, ...rest }: Contract & Omit<ComponentProps<typeof RadioGroupPart>, keyof Contract> = $props();
</script>

<RadioGroupPart {...rest} bind:value {loop} aria-orientation={orientation} data-orientation={orientation} data-variant={variant}>
  {#if children}
    {@render children()}
  {:else}
    {#each items ?? [] as item (typeof item === "string" ? item : item.value)}
      {#if typeof item === "string"}<RadioGroupItem value={item} label={item} />{:else}<RadioGroupItem {...item} />{/if}
    {/each}
  {/if}
</RadioGroupPart>
