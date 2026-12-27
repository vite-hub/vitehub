import type { Editor } from "@tiptap/core";
import type { BrowserFrameViewport } from "../browser-frame/types.ts";

export interface EditorPreviewOptions {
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

export interface EditorPreviewModelEmits {
  "update:modelValue": [value: string];
  "update:hoveredPath": [path: string | undefined];
  "update:activePath": [path: string | undefined];
  "update:viewport": [viewport: BrowserFrameViewport];
  "update:rulers": [rulers: boolean];
}

export interface EditorPreviewRender {
  value: string;
  hoveredPath: string | undefined;
  activePath: string | undefined;
}

export interface EditorPreviewEditorScope<Connected = Editor> {
  value: string;
  update: (value: string) => void;
  connect: (editor: Connected) => void;
}

export interface EditorPreviewSlotsOf<Connected = Editor> {
  default?: (props: EditorPreviewRender) => unknown;
  preview?: (props: EditorPreviewRender) => unknown;
  editor?: (props: EditorPreviewEditorScope<Connected>) => unknown;
  status?: () => unknown;
}

export interface EditorPreviewExposed {
  revealInPreview: (path: string) => void;
  focusInEditor: (path: string) => void;
}
