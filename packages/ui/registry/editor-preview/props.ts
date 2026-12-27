import type { Editor } from "@tiptap/vue-3";
import type { MarkdownEditorError, MarkdownEditorProps } from "../markdown-editor/types.ts";
import type { EditorPreviewModelEmits, EditorPreviewOptions, EditorPreviewSlotsOf } from "./types.ts";

export type EditorPreviewProps = EditorPreviewOptions & Pick<MarkdownEditorProps, "accept" | "components" | "extensions" | "field" | "upload">;

export interface EditorPreviewEmits extends EditorPreviewModelEmits {
  error: [event: MarkdownEditorError];
}

export type EditorPreviewSlots = EditorPreviewSlotsOf<Editor>;
