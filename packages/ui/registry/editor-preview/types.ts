import type { Editor } from "@tiptap/vue-3";
import type { BrowserFrameViewport } from "../browser-frame/types.ts";
import type { MarkdownEditorError, MarkdownEditorProps } from "../markdown-editor/types.ts";

export interface EditorPreviewProps extends Pick<MarkdownEditorProps, "accept" | "components" | "extensions" | "field" | "upload"> {
  modelValue?: string;
  defaultValue?: string;
  hoveredPath?: string;
  defaultHoveredPath?: string;
  activePath?: string;
  defaultActivePath?: string;
  url?: string;
  viewport?: BrowserFrameViewport;
  defaultViewport?: BrowserFrameViewport;
  rulers?: boolean;
  defaultRulers?: boolean;
  windowUrl?: string;
  editorLabel?: string;
  previewLabel?: string;
  editLabel?: string;
  revealLabel?: string;
}

export interface EditorPreviewEmits {
  "update:modelValue": [value: string];
  "update:hoveredPath": [path: string | undefined];
  "update:activePath": [path: string | undefined];
  "update:viewport": [viewport: BrowserFrameViewport];
  "update:rulers": [rulers: boolean];
  error: [event: MarkdownEditorError];
}

export interface EditorPreviewRender {
  value: string;
  hoveredPath: string | undefined;
  activePath: string | undefined;
}

export interface EditorPreviewSlots {
  default?: (props: EditorPreviewRender) => unknown;
  preview?: (props: EditorPreviewRender) => unknown;
  editor?: (props: { value: string; update: (value: string) => void; connect: (editor: Editor) => void }) => unknown;
  status?: () => unknown;
}

export interface EditorPreviewExposed {
  revealInPreview: (path: string) => void;
  focusInEditor: (path: string) => void;
}
