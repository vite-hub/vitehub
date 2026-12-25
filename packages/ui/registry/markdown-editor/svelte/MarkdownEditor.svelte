<script lang="ts">
  import "../../core/vitehub.css";
  import "../../markdown/markdown.css";
  import "../markdown-editor.css";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { untrack } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import EditorShell from "./EditorShell.svelte";
  import OwnEditor from "./OwnEditor.svelte";
  import type { MarkdownEditorEmits, MarkdownEditorProps, MarkdownEditorSlots } from "./types.ts";

  let { value = $bindable(), defaultValue, editor: given, onValueChange, plugins, components, field, extensions, ...shell }: SvelteProps<MarkdownEditorProps, MarkdownEditorEmits, MarkdownEditorSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "defaultValue"> = $props();

  const initial = untrack(() => given);
  const markdown = $derived(value ?? defaultValue ?? "");

  function write(next: string) {
    value = next;
    onValueChange?.(next);
  }
</script>

{#if initial}
  <EditorShell {...shell} editor={initial} />
{:else}
  <OwnEditor {...shell} markdown={() => markdown} onMarkdown={write} {plugins} {components} {field} {extensions} />
{/if}
