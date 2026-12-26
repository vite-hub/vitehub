"use client";

import "../../core/vitehub.css";
import "../../markdown/markdown.css";
import "../markdown-editor.css";
import type { Editor } from "@tiptap/react";
import { EditorContent } from "@tiptap/react";
import { connectUpload, createUploads, markdownHandlers, markdownMenuItems, markdownToolbarItems } from "@vite-hub/ui/editor/core";
import { typesetCss } from "comark-ui";
import { useComarkEditor } from "comark-ui/editor/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { HTMLAttributes } from "react";
import { renderSlot, useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { EditorDragHandle } from "./editor-drag-handle.tsx";
import { EditorSuggestionMenu } from "./editor-suggestion-menu.tsx";
import { EditorToolbar } from "./editor-toolbar.tsx";
import type { MarkdownEditorEmits, MarkdownEditorProps as MarkdownEditorContract, MarkdownEditorSlots } from "./types.ts";

export type MarkdownEditorProps = ReactProps<MarkdownEditorContract, MarkdownEditorEmits, MarkdownEditorSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "defaultValue" | "onError">;

type Shell = Omit<MarkdownEditorProps, "value" | "defaultValue" | "editor" | "onValueChange" | "plugins" | "components" | "field" | "extensions">;

function MarkdownEditorShell({ editor, upload, accept, onError, children, ...rest }: Shell & { editor: Editor | undefined }) {
  const latest = useRef({ upload, accept, onError });
  latest.current = { upload, accept, onError };
  const uploads = useMemo(() => createUploads(() => latest.current), []);
  const enabled = uploads.enabled();
  const handlers = useMemo(() => markdownHandlers(uploads.options), [uploads]);

  useEffect(() => {
    const options = uploads.options();
    if (!editor || !options) return;
    return connectUpload(editor, options);
  }, [editor, uploads, enabled]);

  if (!editor) return null;
  return (
    <div {...rest} data-slot="markdown-editor" className={["vh-markdown-editor", rest.className].filter(Boolean).join(" ")}>
      <div className="vh-markdown-editor-content vh-typeset" data-slot="markdown-editor-content">
        <style data-comark-typeset="">{typesetCss}</style>
        <EditorContent editor={editor} />
      </div>
      <EditorToolbar editor={editor} handlers={handlers} items={markdownToolbarItems} />
      <EditorSuggestionMenu editor={editor} handlers={handlers} items={markdownMenuItems(enabled)} />
      <EditorDragHandle editor={editor} />
      {renderSlot(children, { editor })}
    </div>
  );
}

function OwnEditor({ markdown, onMarkdown, plugins, components, field, extensions, ...shell }: Shell & Pick<MarkdownEditorProps, "plugins" | "components" | "field" | "extensions"> & { markdown: string; onMarkdown: (value: string) => void }) {
  const { editor } = useComarkEditor(markdown, { onChange: onMarkdown, plugins, components, field, extensions });
  return <MarkdownEditorShell {...shell} editor={editor} />;
}

export function MarkdownEditor({ value, defaultValue, editor: given, onValueChange, plugins, components, field, extensions, ...shell }: MarkdownEditorProps) {
  const [markdown, setMarkdown] = useModel(value, defaultValue ?? "", onValueChange);
  const [initial] = useState(given);
  return initial
    ? <MarkdownEditorShell {...shell} editor={initial} />
    : <OwnEditor {...shell} markdown={markdown} onMarkdown={setMarkdown} plugins={plugins} components={components} field={field} extensions={extensions} />;
}
