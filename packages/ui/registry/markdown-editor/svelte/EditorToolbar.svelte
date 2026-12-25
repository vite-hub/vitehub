<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { BubbleMenuPlugin } from "@tiptap/extension-bubble-menu";
  import { PluginKey } from "@tiptap/pm/state";
  import { Toggle, ToggleIcon } from "@ui-sdk/svelte/toggle";
  import { Toolbar, ToolbarGroup, ToolbarSeparator } from "@ui-sdk/svelte/toolbar";
  import { bubbleOptions, isItemActive, isItemDisabled, itemContent, itemName, runItem } from "@vite-hub/ui/editor/core";
  import type { EditorHandlers, EditorToolbarItem } from "@vite-hub/ui/editor/core";
  import { tick, untrack } from "svelte";
  import EditorIcon from "./EditorIcon.svelte";

  let { editor, handlers, items }: { editor: Editor; handlers: EditorHandlers; items: EditorToolbarItem[][] } = $props();

  const pluginKey = new PluginKey("bubbleMenu");
  let element = $state<HTMLElement>();
  let visible = $state(false);
  let version = $state(0);

  $effect(() => {
    const host = element;
    if (!host) return;
    return untrack(() => {
      if (editor.isDestroyed) return;
      host.style.visibility = "hidden";
      host.style.position = "absolute";
      const options = bubbleOptions({
        editor,
        pluginKey,
        visible: next => { visible = next; },
        afterRender: run => { void tick().then(run); },
      });
      editor.registerPlugin(BubbleMenuPlugin({ editor, element: host, pluginKey, options }));
      host.remove();
      return () => {
        if (!editor.isDestroyed) editor.unregisterPlugin(pluginKey);
      };
    });
  });

  $effect(() => {
    if (!visible) return;
    const refresh = () => { version += 1; };
    editor.on("transaction", refresh);
    return () => { editor.off("transaction", refresh); };
  });

  const read = <T,>(value: () => T): T => {
    void version;
    return value();
  };
</script>

{#snippet content(shown: { icon?: string; label?: string })}
  {#if shown.icon}<ToggleIcon><EditorIcon name={shown.icon} /></ToggleIcon>{/if}
  {#if shown.label}<span data-slot="editor-toolbar-label">{shown.label}</span>{/if}
{/snippet}

<div bind:this={element} class="vh-editor-toolbar-root" tabindex="-1">
  {#if visible}
    <Toolbar aria-label="Formatting" class="vh-editor-toolbar" data-layout="bubble">
      {#each items as group, groupIndex}
        <ToolbarGroup>
          {#each group as item}
            <Toggle
              data-size="sm"
              aria-label={itemName(item)}
              disabled={read(() => isItemDisabled(handlers, editor, item))}
              pressed={read(() => isItemActive(handlers, editor, item))}
              onPressedChange={(_pressed, details) => runItem(handlers, editor, item, details.event ?? new Event("click"))}
            >
              {@render content(read(() => itemContent(handlers, editor, item)))}
            </Toggle>
          {/each}
        </ToolbarGroup>
        {#if groupIndex < items.length - 1}<ToolbarSeparator />{/if}
      {/each}
    </Toolbar>
  {/if}
</div>
