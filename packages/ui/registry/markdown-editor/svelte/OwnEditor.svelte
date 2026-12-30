<script lang="ts">
  import { createComarkEditor } from "comark-ui/editor/svelte";
  import { untrack } from "svelte";
  import type { ComponentProps } from "svelte";
  import type { MarkdownEditorProps } from "./types.ts";
  import EditorShell from "./EditorShell.svelte";

  let { markdown, onMarkdown, plugins, components, field, extensions, ...shell }: Omit<ComponentProps<typeof EditorShell>, "editor"> & Pick<MarkdownEditorProps, "plugins" | "components" | "field" | "extensions"> & {
    markdown: () => string;
    onMarkdown: (value: string) => void;
  } = $props();

  const state = createComarkEditor(() => markdown(), { onChange: value => onMarkdown(value), ...untrack(() => ({ plugins, components, field, extensions })) });
</script>

{#if state.editor}
  <EditorShell {...shell} editor={state.editor} />
{/if}
