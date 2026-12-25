import type { Editor } from "@tiptap/core";
// doctor-disable-next-line vitehub/prefer-vite-hub-imports -- vite-hub depends on @vite-hub/ui, so this package imports the owner path.
import { uploadFiles } from "@vite-hub/blob/client";
import { invariant } from "@vite-hub/internal/invariant";
import { chooseFiles, uploadKey, uploadPlugin, type UploadOptions } from "comark-ui/editor";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";
import { createEditorHandlers, type EditorHandlers } from "./handlers.ts";
import type { EditorSuggestionMenuItem } from "./suggestions.ts";
import type { EditorToolbarItem } from "./toolbar.ts";

/** Sends one file and resolves with the URL the document links to. Call `progress` with a fraction from 0 to 1. */
export type MarkdownEditorUpload = (file: File, progress: (fraction: number) => void) => Promise<string>;

/** An upload that failed. Its placeholder is gone from the document. */
export interface MarkdownEditorError {
  error: unknown;
  file: File;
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

export const markdownToolbarItems: EditorToolbarItem[][] = [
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

/** The items of the "/" menu: the blocks, and Image when there is an upload. */
export const markdownMenuItems = (hasUpload: boolean): EditorSuggestionMenuItem[] => (hasUpload ? [...blocks, image] : blocks);

/** What the editor reads of an upload at the moment it needs it. */
export interface MarkdownUploadSource {
  upload?: string | MarkdownEditorUpload | undefined;
  accept?: ((file: File) => boolean) | undefined;
  onError?: ((event: MarkdownEditorError) => void) | undefined;
}

const acceptMedia = (file: File): boolean => /^(?:image|video|audio)\//.test(file.type);

/**
 * The options of the upload plugin, or `undefined` while there is no `upload`. They read `source` on each use, so an
 * `upload`, `accept`, or `onError` that changes later is the one that runs, and the plugin stays registered.
 */
export function createUploads(source: () => MarkdownUploadSource): { options: () => UploadOptions | undefined, enabled: () => boolean } {
  let route: string | MarkdownEditorUpload | undefined;
  let send: MarkdownEditorUpload | undefined;
  const sender = (): MarkdownEditorUpload | undefined => {
    const current = source().upload;
    if (current !== route) {
      route = current;
      send = typeof current === "string" ? blobUpload(current) : current;
    }
    return send;
  };
  const options: UploadOptions = {
    upload: (file, progress) => {
      const current = sender();
      invariant(current, "the upload plugin is registered only while an upload is set");
      return current(file, progress);
    },
    accept: file => (source().accept ?? acceptMedia)(file),
    onError: (error, file) => source().onError?.({ error, file }),
  };
  return { enabled: () => Boolean(sender()), options: () => (sender() ? options : undefined) };
}

/** Registers the upload plugin on `editor`, and returns what unregisters it. An editor that has the plugin already is left alone. */
export function connectUpload(editor: Editor, uploads: UploadOptions): () => void {
  if (uploadKey.getState(editor.state)) return () => {};
  editor.registerPlugin(uploadPlugin(uploads));
  return () => {
    if (!editor.isDestroyed) editor.unregisterPlugin(uploadKey);
  };
}

/** The handlers of the menus, with Image that opens the file picker when there is an upload. */
export function markdownHandlers(uploads: () => UploadOptions | undefined): EditorHandlers {
  return {
    ...createEditorHandlers(),
    image: {
      canExecute: () => Boolean(uploads()),
      execute: current => ({ run: () => { const options = uploads(); return options ? chooseFiles(current.view, options) : false; } }),
      isActive: () => false,
      isDisabled: () => !uploads(),
    },
  };
}
