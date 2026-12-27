<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { connectUpload, createUploads, markdownHandlers, markdownMenuItems, markdownToolbarItems } from "@vite-hub/ui/editor/core";
  import type { MarkdownEditorError, MarkdownEditorUpload } from "@vite-hub/ui/editor/core";
  import { typesetCss } from "comark-ui";
  import { editorContent } from "comark-ui/editor/svelte";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import EditorDragHandle from "./EditorDragHandle.svelte";
  import EditorSuggestionMenu from "./EditorSuggestionMenu.svelte";
  import EditorToolbar from "./EditorToolbar.svelte";

  let { editor, upload, accept, onError, children, ...rest }: {
    editor: Editor;
    upload?: string | MarkdownEditorUpload;
    accept?: (file: File) => boolean;
    onError?: (event: MarkdownEditorError) => void;
    children?: Snippet<[{ editor: Editor }]>;
  } & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();

  const uploads = createUploads(() => ({ upload, accept, onError }));
  const enabled = $derived(uploads.enabled());
  const handlers = markdownHandlers(uploads.options);

  $effect(() => {
    const options = enabled ? uploads.options() : undefined;
    if (!options || editor.isDestroyed) return;
    return connectUpload(editor, options);
  });
</script>

<div {...rest} data-slot="markdown-editor" class={["vh-markdown-editor", rest.class]}>
  <div class="vh-markdown-editor-content vh-typeset" data-slot="markdown-editor-content">
    {@html `<style data-comark-typeset="">${typesetCss}</style>`}
    <div {@attach element => { editorContent(element, editor); }}></div>
  </div>
  <EditorToolbar {editor} {handlers} items={markdownToolbarItems} />
  <EditorSuggestionMenu {editor} {handlers} items={markdownMenuItems(enabled)} />
  <EditorDragHandle {editor} />
  {@render children?.({ editor })}
</div>
