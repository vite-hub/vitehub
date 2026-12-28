<script lang="ts">
  import "../../core/vitehub.css";
  import "../empty.css";
  import CircleAlert from "@lucide/svelte/icons/circle-alert";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { EmptyProps, EmptySlots } from "../types.ts";
  import EmptyContent from "./EmptyContent.svelte";
  import EmptyDescription from "./EmptyDescription.svelte";
  import EmptyHeader from "./EmptyHeader.svelte";
  import EmptyMedia from "./EmptyMedia.svelte";
  import EmptyTitle from "./EmptyTitle.svelte";

  let { title, description, tone = "neutral", size = "md", variant = "ghost", icon, actions, children, ...rest }: SvelteProps<EmptyProps, NoEmits, EmptySlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title"> = $props();
</script>

<div {...rest} data-slot="empty" data-size={size} data-tone={tone} data-variant={variant}>
  {#if children}
    {@render children()}
  {:else}
    <EmptyHeader role={tone === "error" ? "alert" : "status"}>
      {#if icon || tone === "error"}
        <EmptyMedia aria-hidden="true">{#if icon}{@render icon()}{:else}<CircleAlert />{/if}</EmptyMedia>
      {/if}
      {#if title}<EmptyTitle>{title}</EmptyTitle>{/if}
      {#if description}<EmptyDescription>{description}</EmptyDescription>{/if}
    </EmptyHeader>
    {#if actions}<EmptyContent>{@render actions()}</EmptyContent>{/if}
  {/if}
</div>
