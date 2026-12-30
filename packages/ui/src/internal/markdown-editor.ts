import type { AnyExtension } from "@tiptap/core";
import type { Editor } from "@tiptap/vue-3";
import { useComarkEditor, type UseComarkEditorOptions } from "comark-ui/editor/vue";
import { computed, type ComputedRef, type MaybeRef, provide, type Ref, unref, watch } from "vue";
import { editorHandlersKey, type EditorHandlers } from "../editor/handlers.ts";
import { blobUpload, connectUpload, createUploads, markdownHandlers, markdownMenuItems, markdownToolbarItems, type MarkdownEditorError, type MarkdownEditorUpload } from "../editor/markdown.ts";
import type { EditorSuggestionMenuItem } from "../editor/suggestions.ts";
import type { EditorToolbarItem } from "../editor/toolbar.ts";

export { blobUpload, type MarkdownEditorError, type MarkdownEditorUpload };

export interface UseMarkdownEditorOptions {
  /** An editor the app made, such as a Realtime room's. It is read once, and `markdown` is not bound to it. */
  editor?: Editor;
  /** A Blob upload route or a callback that uploads one file. Pass a ref to change it later. */
  upload?: MaybeRef<string | MarkdownEditorUpload | undefined>;
  /** Which files to take. Images, video, and audio by default. Pass a ref to change the callback later. */
  accept?: MaybeRef<((file: File) => boolean) | undefined>;
  /** Parse plugins the page renders with, so a document only they read opens read-only. */
  plugins?: NonNullable<UseComarkEditorOptions["plugins"]>;
  /** What each Comark block shows in its header, with the props it edits as typed fields, or `false` for bare elements. */
  components?: UseComarkEditorOptions["components"];
  /** Draws a typed prop's field, such as a media picker. Return `undefined` for the editor's own field. */
  field?: UseComarkEditorOptions["field"];
  /** Extra Tiptap extensions for the editor bound to `markdown`. */
  extensions?: AnyExtension[];
  onError?: (event: MarkdownEditorError) => void;
}

export interface UseMarkdownEditorReturn {
  editor: ComputedRef<Editor | undefined>;
  toolbarItems: EditorToolbarItem[][];
  menuItems: ComputedRef<EditorSuggestionMenuItem[]>;
}

/**
 * The state of a Markdown editor on comark-ui's editor: the editor bound to `markdown`, or the one given, with the upload
 * plugin on it when there is an `upload`, and the items of its bubble toolbar and "/" menu. It provides the handlers that
 * the menus run. Call it in `setup()`.
 */
export function useMarkdownEditor(markdown: Ref<string>, options: UseMarkdownEditorOptions = {}): UseMarkdownEditorReturn {
  const initialEditor = options.editor;
  const own = initialEditor ? undefined : useComarkEditor(markdown, { components: options.components, extensions: options.extensions, field: options.field, plugins: options.plugins });
  const editor = computed(() => initialEditor ?? own?.editor.value);

  const uploads = createUploads(() => ({ upload: unref(options.upload), accept: unref(options.accept), onError: options.onError }));
  const upload = computed(() => uploads.options());
  watch([editor, upload], ([current, enabled], _, onCleanup) => {
    if (current && enabled) onCleanup(connectUpload(current, enabled));
  }, { immediate: true });

  const handlers = computed<EditorHandlers>(() => markdownHandlers(uploads.options));
  provide(editorHandlersKey, handlers);

  return { editor, toolbarItems: markdownToolbarItems, menuItems: computed(() => markdownMenuItems(uploads.enabled())) };
}
