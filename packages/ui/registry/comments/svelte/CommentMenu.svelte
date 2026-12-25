<script lang="ts">
  import { Menu, MenuContent, MenuGroup, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/svelte/menu";
  import type { Snippet } from "svelte";
  import CommentIcon from "./CommentIcon.svelte";

  let { items, class: className, trigger }: {
    items: readonly (readonly { label: string; icon?: string; onSelect: () => void | Promise<void> }[])[];
    class: string;
    trigger: Snippet<[Record<string, unknown>]>;
  } = $props();

  function triggerProps(part: Record<string, unknown>): Record<string, unknown> {
    const { "data-slot": _slot, children: _children, ...kept } = part;
    return kept;
  }
</script>

<Menu>
  <MenuTrigger>
    {#snippet render({ props: part })}
      {@render trigger(triggerProps(part))}
    {/snippet}
  </MenuTrigger>
  <MenuContent align="end" class={className} sideOffset={8}>
    {#each items as group, index (index)}
      {#if index}<MenuSeparator />{/if}
      <MenuGroup>
        {#each group as item (item.label)}
          <MenuItem label={item.label} onSelect={() => void item.onSelect()}>
            {#if item.icon}<MenuItemIcon><CommentIcon name={item.icon} /></MenuItemIcon>{/if}
            <span>{item.label}</span>
          </MenuItem>
        {/each}
      </MenuGroup>
    {/each}
  </MenuContent>
</Menu>
