import type { AnyExtension, Editor } from "@tiptap/core";
import type { MarkdownEditorError, MarkdownEditorUpload } from "@vite-hub/ui/editor/core";
import type { CreateComarkEditorOptions } from "comark-ui/editor/svelte";

export type { MarkdownEditorError, MarkdownEditorUpload };

export interface MarkdownEditorProps {
  modelValue?: string;
  defaultValue?: string;
  editor?: Editor;
  upload?: string | MarkdownEditorUpload;
  accept?: (file: File) => boolean;
  plugins?: CreateComarkEditorOptions["plugins"];
  components?: CreateComarkEditorOptions["components"];
  field?: CreateComarkEditorOptions["field"];
  extensions?: AnyExtension[];
}

export interface MarkdownEditorEmits {
  "update:modelValue": [value: string];
  error: [event: MarkdownEditorError];
}

export interface MarkdownEditorSlots {
  default?: (props: { editor: Editor }) => unknown;
}
