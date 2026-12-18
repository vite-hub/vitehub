import type { AnyExtension } from "@tiptap/core";
import type { Editor } from "@tiptap/vue-3";
import type { MarkdownEditorError, MarkdownEditorUpload, UseMarkdownEditorOptions } from "@vite-hub/ui/editor";

export type { MarkdownEditorError, MarkdownEditorUpload };

export interface MarkdownEditorProps {
  defaultValue?: string;
  editor?: Editor;
  upload?: string | MarkdownEditorUpload;
  accept?: (file: File) => boolean;
  plugins?: UseMarkdownEditorOptions["plugins"];
  components?: UseMarkdownEditorOptions["components"];
  field?: UseMarkdownEditorOptions["field"];
  extensions?: AnyExtension[];
}

export interface MarkdownEditorEmits {
  "update:modelValue": [value: string];
  error: [event: MarkdownEditorError];
}

export interface MarkdownEditorSlots {
  default?: (props: { editor: Editor }) => unknown;
}
