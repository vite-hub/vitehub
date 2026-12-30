<script lang="ts">
  import { MenuTrigger } from "@ui-sdk/svelte/menu";
  import type { Component, Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut } from "../../dropdown-menu/svelte/index.ts";

  let { label, items, onSelect, children, ...attrs }: {
    label: string;
    items: { id: string; label: string; icon: Component<{ "aria-hidden"?: "true" }>; shortcut?: string }[];
    onSelect: (id: string) => void;
    children?: Snippet;
  } & Omit<HTMLButtonAttributes, "children"> = $props();

  let open = $state(false);

  function shortcutKeys(event: KeyboardEvent) {
    const match = items.find(item => item.shortcut?.toLowerCase() === event.key.toLowerCase());
    if (!match) return;
    event.preventDefault();
    open = false;
    onSelect(match.id);
  }
</script>

<DropdownMenu bind:open>
  <MenuTrigger>
    {#snippet render({ props: part, state, children: inner })}<button {...part} {...attrs} aria-label={label} title={label}>{@render inner?.(state)}</button>{/snippet}
    {@render children?.()}
  </MenuTrigger>
  <DropdownMenuContent onkeydowncapture={shortcutKeys}>
    {#each items as item (item.id)}
      <DropdownMenuItem value={item.id} onSelect={() => onSelect(item.id)}>
        <item.icon aria-hidden="true" />
        {item.label}
        {#if item.shortcut}<DropdownMenuShortcut>{item.shortcut.toUpperCase()}</DropdownMenuShortcut>{/if}
      </DropdownMenuItem>
    {/each}
  </DropdownMenuContent>
</DropdownMenu>
