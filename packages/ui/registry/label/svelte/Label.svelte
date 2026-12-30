<script lang="ts">
  import "../../core/vitehub.css";
  import "../label.css";
  import { Label as LabelPart } from "@ui-sdk/svelte/label";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { LabelProps, LabelSlots } from "../types.ts";

  let { label, children, ...rest }: SvelteProps<LabelProps, NoEmits, LabelSlots> & Omit<ComponentProps<typeof LabelPart>, "children"> = $props();
</script>

<LabelPart {...rest} data-slot="label">{#if children}{@render children()}{:else}{label}{/if}</LabelPart>
