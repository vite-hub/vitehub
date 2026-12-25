<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { defaultComputePositionConfig, DragHandlePlugin, dragHandlePluginDefaultKey, normalizeNestedOptions } from "@tiptap/extension-drag-handle";
  import GripVertical from "@lucide/svelte/icons/grip-vertical";
  import { dragHandleClass, dragHandlePosition, followPlace, selectBlock } from "@vite-hub/ui/editor/core";
  import { Button } from "../../button/svelte/index.ts";

  let { editor }: { editor: Editor } = $props();

  let element = $state<HTMLElement>();
  let current: number | undefined;

  $effect(() => {
    if (!element || editor.isDestroyed) return;
    element.style.visibility = "hidden";
    element.style.position = "absolute";
    element.dataset.dragging = "false";
    const { plugin, unbind } = DragHandlePlugin({
      editor,
      element,
      pluginKey: dragHandlePluginDefaultKey,
      computePositionConfig: { ...defaultComputePositionConfig, ...dragHandlePosition },
      onNodeChange: ({ pos }) => { current = pos; },
      nestedOptions: normalizeNestedOptions(false),
    });
    editor.registerPlugin(plugin);
    const stop = followPlace(element);
    return () => {
      stop();
      if (!editor.isDestroyed) editor.unregisterPlugin(dragHandlePluginDefaultKey);
      unbind();
    };
  });
</script>

<div bind:this={element} class="vh-editor-drag-handle" data-slot="editor-drag-handle">
  <Button aria-label="Drag to move, or press to select the block" data-part="editor-drag-handle-button" size="sm" variant="ghost" class={dragHandleClass(undefined)} onclick={() => selectBlock(editor, current)}>
    {#snippet icon()}<GripVertical aria-hidden="true" data-slot="icon" width="1em" height="1em" />{/snippet}
  </Button>
</div>
