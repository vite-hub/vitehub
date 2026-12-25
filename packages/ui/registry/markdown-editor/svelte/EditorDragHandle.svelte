<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { untrack } from "svelte";
  import { defaultComputePositionConfig, DragHandlePlugin, dragHandlePluginDefaultKey, normalizeNestedOptions } from "@tiptap/extension-drag-handle";
  import { dragHandleClass, dragHandlePosition, followPlace, selectBlock } from "@vite-hub/ui/editor/core";
  import { Button } from "../../button/svelte/index.ts";
  import EditorIcon from "./EditorIcon.svelte";

  let { editor }: { editor: Editor } = $props();

  let element = $state<HTMLElement>();
  let current: number | undefined;

  $effect(() => {
    const host = element;
    if (!host) return;
    return untrack(() => {
      if (editor.isDestroyed) return;
      host.style.visibility = "hidden";
      host.style.position = "absolute";
      host.dataset.dragging = "false";
      const { plugin, unbind } = DragHandlePlugin({
        editor,
        element: host,
        pluginKey: dragHandlePluginDefaultKey,
        computePositionConfig: { ...defaultComputePositionConfig, ...dragHandlePosition },
        onNodeChange: ({ pos }) => { current = pos; },
        nestedOptions: normalizeNestedOptions(false),
      });
      editor.registerPlugin(plugin);
      const stop = followPlace(host);
      return () => {
        stop();
        if (!editor.isDestroyed) editor.unregisterPlugin(dragHandlePluginDefaultKey);
        unbind();
      };
    });
  });
</script>

<div bind:this={element} class="vh-editor-drag-handle" data-slot="editor-drag-handle">
  <Button aria-label="Drag to move, or press to select the block" data-part="editor-drag-handle-button" size="sm" variant="ghost" class={dragHandleClass(undefined)} onclick={() => selectBlock(editor, current)}>
    {#snippet icon()}<EditorIcon name="i-lucide-grip-vertical" bare />{/snippet}
  </Button>
</div>
