import type { AnyExtension, Editor } from "@tiptap/core";
import type { MarkdownEditorError, MarkdownEditorUpload } from "@vite-hub/ui/editor/core";
import type { UseComarkEditorOptions } from "comark-ui/editor/react";

export type { MarkdownEditorError, MarkdownEditorUpload };

export interface MarkdownEditorProps {
  modelValue?: string;
  defaultValue?: string;
  editor?: Editor;
  upload?: string | MarkdownEditorUpload;
  accept?: (file: File) => boolean;
  plugins?: UseComarkEditorOptions["plugins"];
  components?: UseComarkEditorOptions["components"];
  field?: UseComarkEditorOptions["field"];
  extensions?: AnyExtension[];
}

export interface MarkdownEditorEmits {
  "update:modelValue": [value: string];
  error: [event: MarkdownEditorError];
}

export interface MarkdownEditorSlots {
  default?: (props: { editor: Editor }) => unknown;
}
