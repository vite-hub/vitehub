<script lang="ts">
  import "../../core/vitehub.css";
  import "../avatar.css";
  import { Avatar as AvatarPart } from "@ui-sdk/svelte/avatar";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AvatarProps, AvatarSlots } from "../types.ts";
  import AvatarFallback from "./AvatarFallback.svelte";
  import AvatarImage from "./AvatarImage.svelte";

  let { size = "md", src, alt, fallback, children, ...rest }: SvelteProps<AvatarProps, NoEmits, AvatarSlots> & Omit<ComponentProps<typeof AvatarPart>, "children"> = $props();
</script>

<AvatarPart {...rest} data-slot="avatar" data-size={size}>
  {#if children}
    {@render children()}
  {:else}
    {#if src}<AvatarImage {src} alt={alt ?? ""} />{/if}
    <AvatarFallback>{fallback}</AvatarFallback>
  {/if}
</AvatarPart>
