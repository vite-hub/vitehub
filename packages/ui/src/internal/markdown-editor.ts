import type { AnyExtension } from "@tiptap/core";
import type { Editor } from "@tiptap/vue-3";
import { uploadFiles } from "@vite-hub/blob/client";
import { chooseFiles, uploadKey, uploadPlugin, type UploadOptions } from "comark-ui/editor";
import { useComarkEditor, type UseComarkEditorOptions } from "comark-ui/editor/vue";
import { computed, type ComputedRef, type MaybeRef, provide, type Ref, shallowRef, unref, watch, watchEffect } from "vue";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";
import { createEditorHandlers, editorHandlersKey, type EditorHandlers } from "../editor/handlers.ts";
import type { EditorSuggestionMenuItem, EditorToolbarItem } from "../ui-sdk/editor.ts";

/** Sends one file and resolves with the URL the document links to. Call `progress` with a fraction from 0 to 1. */
export type MarkdownEditorUpload = (file: File, progress: (fraction: number) => void) => Promise<string>;

/** An upload that failed. Its placeholder is gone from the document. */
export interface MarkdownEditorError {
  error: unknown;
  file: File;
}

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
 * Uploads to a route that returns the result of `blob.handleUpload()`, with progress, and resolves with the stored
 * object's URL. The Blob store has to be served (`blob.serve`), so the object has a URL to link.
 */
export function blobUpload(route: string): MarkdownEditorUpload {
  return async (file, progress) => {
    const [object] = await uploadFiles(route, [file], { onProgress: (percent) => progress(percent / 100) });
    if (!object?.url) throw uiErrorDiagnostics.UI_MARKDOWN_UPLOAD_URL_MISSING({ route, file: file.name });
    return object.url;
  };
}

const toolbarItems: EditorToolbarItem[][] = [
  [
    { kind: "mark", mark: "bold", icon: "i-lucide-bold", "aria-label": "Bold" },
    { kind: "mark", mark: "italic", icon: "i-lucide-italic", "aria-label": "Italic" },
    { kind: "mark", mark: "strike", icon: "i-lucide-strikethrough", "aria-label": "Strikethrough" },
    { kind: "mark", mark: "code", icon: "i-lucide-code", "aria-label": "Code" },
  ],
  [
    { kind: "heading", level: 1, icon: "i-lucide-heading-1", "aria-label": "Heading 1" },
    { kind: "heading", level: 2, icon: "i-lucide-heading-2", "aria-label": "Heading 2" },
    { kind: "heading", level: 3, icon: "i-lucide-heading-3", "aria-label": "Heading 3" },
  ],
  [
    { kind: "bulletList", icon: "i-lucide-list", "aria-label": "Bulleted list" },
    { kind: "orderedList", icon: "i-lucide-list-ordered", "aria-label": "Numbered list" },
    { kind: "blockquote", icon: "i-lucide-quote", "aria-label": "Quote" },
  ],
];

const blocks: EditorSuggestionMenuItem[] = [
  { type: "label", label: "Blocks" },
  { kind: "paragraph", label: "Text", icon: "i-lucide-type" },
  { kind: "heading", level: 1, label: "Heading 1", icon: "i-lucide-heading-1" },
  { kind: "heading", level: 2, label: "Heading 2", icon: "i-lucide-heading-2" },
  { kind: "heading", level: 3, label: "Heading 3", icon: "i-lucide-heading-3" },
  { kind: "bulletList", label: "Bulleted list", icon: "i-lucide-list" },
  { kind: "orderedList", label: "Numbered list", icon: "i-lucide-list-ordered" },
  { kind: "blockquote", label: "Quote", icon: "i-lucide-quote" },
  { kind: "codeBlock", label: "Code block", icon: "i-lucide-square-code" },
  { kind: "horizontalRule", label: "Divider", icon: "i-lucide-minus" },
];
const image: EditorSuggestionMenuItem = { kind: "image", label: "Image", description: "Upload an image, video, or audio file", icon: "i-lucide-image" };

/**
 * The state of a Markdown editor on comark-ui's editor: the editor bound to `markdown`, or the one given, with the upload
 * plugin on it when there is an `upload`, and the items of its bubble toolbar and "/" menu. It provides the handlers that
 * the menus run. Call it in `setup()`.
 */
export function useMarkdownEditor(markdown: Ref<string>, options: UseMarkdownEditorOptions = {}): UseMarkdownEditorReturn {
  const initialEditor = options.editor;
  const own = initialEditor ? undefined : useComarkEditor(markdown, { components: options.components, extensions: options.extensions, field: options.field, plugins: options.plugins });
  const editor = computed(() => initialEditor ?? own?.editor.value);

  const upload = shallowRef<UploadOptions>();
  watchEffect(() => {
    const route = unref(options.upload);
    const send = typeof route === "string" ? blobUpload(route) : route;
    upload.value = send && {
      upload: send,
      accept: unref(options.accept) ?? ((file) => /^(?:image|video|audio)\//.test(file.type)),
      onError: (error, file) => options.onError?.({ error, file }),
    };
  });
  watch([editor, upload], ([current, uploads], _, onCleanup) => {
    if (!current || !uploads || uploadKey.getState(current.state)) return;
    current.registerPlugin(uploadPlugin(uploads));
    onCleanup(() => {
      if (!current.isDestroyed) current.unregisterPlugin(uploadKey);
    });
  }, { immediate: true });

  const handlers = computed<EditorHandlers>(() => ({
    ...createEditorHandlers(),
    image: {
      canExecute: () => Boolean(upload.value),
      execute: current => ({ run: () => (upload.value ? chooseFiles(current.view, upload.value) : false) }),
      isActive: () => false,
      isDisabled: () => !upload.value,
    },
  }));
  provide(editorHandlersKey, handlers);

  return { editor, toolbarItems, menuItems: computed(() => (upload.value ? [...blocks, image] : blocks)) };
}
