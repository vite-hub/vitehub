"use client";

import "../../core/vitehub.css";
import "../editor-preview.css";
import type { Editor } from "@tiptap/core";
import { PencilLine, ScanEye } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { renderSlot, useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { BrowserFrame } from "../../browser-frame/react/index.ts";
import { MarkdownEditor } from "../../markdown-editor/react/index.ts";
import type { MarkdownEditorError, MarkdownEditorProps } from "../../markdown-editor/react/index.ts";
import { createEditorPreview } from "../core.ts";
import type { EditorPreviewEdit, EditorPreviewPlace } from "../core.ts";
import type { EditorPreviewExposed, EditorPreviewModelEmits, EditorPreviewOptions, EditorPreviewRender, EditorPreviewSlotsOf } from "../types.ts";

export type EditorPreviewProps = ReactProps<
  EditorPreviewOptions & Pick<MarkdownEditorProps, "accept" | "components" | "extensions" | "field" | "upload">,
  EditorPreviewModelEmits & { error: [event: MarkdownEditorError] },
  EditorPreviewSlotsOf<Editor>
> & { ref?: Ref<EditorPreviewExposed> };

function placed(place: EditorPreviewPlace | { top: string }): CSSProperties & Record<string, string> {
  return "left" in place ? { "--vh-editor-preview-top": place.top, "--vh-editor-preview-left": place.left } : { "--vh-editor-preview-top": place.top };
}

function Connect({ editor, connect }: { editor: Editor; connect: (editor: Editor) => void }) {
  useEffect(() => connect(editor), [editor, connect]);
  return null;
}

function Frame({ windowUrl, children }: { windowUrl: string | undefined; children: ReactNode }) {
  return windowUrl
    ? <BrowserFrame controls={["dots", "address"]} url={windowUrl}>{children}</BrowserFrame>
    : <div data-slot="editor-preview-body">{children}</div>;
}

export function EditorPreview(props: EditorPreviewProps) {
  const {
    value: boundValue,
    defaultValue,
    hoveredPath: boundHoveredPath,
    defaultHoveredPath,
    activePath: boundActivePath,
    defaultActivePath,
    url,
    viewport: boundViewport,
    defaultViewport,
    rulers: boundRulers,
    defaultRulers,
    windowUrl,
    editorLabel = "Editor",
    previewLabel = "Preview",
    editLabel = "Edit",
    revealLabel = "Show in preview",
    accept,
    components,
    extensions,
    field,
    upload,
    onValueChange,
    onHoveredPathChange,
    onActivePathChange,
    onViewportChange,
    onRulersChange,
    onError,
    editor: editorSlot,
    status,
    preview: previewSlot,
    children,
    ref,
  } = props;
  const [value, setValue] = useModel(boundValue, defaultValue ?? "", onValueChange);
  const [localHoveredPath, setHoveredPath] = useModel(boundHoveredPath, defaultHoveredPath, onHoveredPathChange);
  const [localActivePath, setActivePath] = useModel(boundActivePath, defaultActivePath, onActivePathChange);
  const hoveredPath = "hoveredPath" in props ? boundHoveredPath : localHoveredPath;
  const activePath = "activePath" in props ? boundActivePath : localActivePath;
  const [viewport, setViewport] = useModel(boundViewport, defaultViewport ?? "desktop", onViewportChange);
  const [rulers, setRulers] = useModel(boundRulers, defaultRulers ?? false, onRulersChange);
  const [editor, setEditor] = useState<Editor>();
  const [edit, setEdit] = useState<EditorPreviewEdit>();
  const [revealAt, setReveal] = useState<EditorPreviewPlace>();
  const [editorPane, setEditorPane] = useState<HTMLDivElement | null>(null);
  const [previewPane, setPreviewPane] = useState<HTMLElement | null>(null);
  const current = { editor, editorPane, previewPane, hoveredPath, activePath, setHoveredPath, setActivePath, controlledHover: "hoveredPath" in props };
  const latest = useRef(current);
  latest.current = current;
  const [preview] = useState(() => createEditorPreview({
    editor: () => latest.current.editor,
    disconnectEditor: current => setEditor(connected => connected === current ? undefined : connected),
    editorPane: () => latest.current.editorPane,
    previewPane: () => latest.current.previewPane,
    hoveredPath: () => latest.current.hoveredPath,
    activePath: () => latest.current.activePath,
    setHoveredPath: (path) => {
      if (!latest.current.controlledHover) latest.current.hoveredPath = path;
      latest.current.setHoveredPath(path);
    },
    setActivePath: (path) => {
      latest.current.setActivePath(path);
    },
    setEdit,
    setReveal,
  }));
  const { revealInPreview, focusInEditor } = preview;

  useEffect(() => (editorPane && previewPane ? preview.connect() : undefined), [preview, editorPane, previewPane]);
  useEffect(() => (editor ? preview.connectEditor(editor) : undefined), [preview, editor]);
  useEffect(() => preview.hoveredChanged(), [preview, editor, hoveredPath]);
  useEffect(() => preview.activeChanged(), [preview, editor, editorPane, activePath]);
  useImperativeHandle(ref, () => ({ revealInPreview, focusInEditor }), [revealInPreview, focusInEditor]);

  const render: EditorPreviewRender = { value, hoveredPath, activePath };
  return (
    <div data-slot="editor-preview" data-window={windowUrl ? "" : undefined}>
      <Frame windowUrl={windowUrl}>
        <div data-slot="editor-preview-panes">
          <section aria-label={editorLabel} data-slot="editor-preview-editor">
            <div ref={setEditorPane} data-slot="editor-preview-editor-scroll">
              {editorSlot === undefined
                ? (
                    <MarkdownEditor value={value} onValueChange={setValue} accept={accept} components={components} extensions={extensions} field={field} upload={upload} onError={onError}>
                      {({ editor: current }) => <Connect editor={current} connect={setEditor} />}
                    </MarkdownEditor>
                  )
                : renderSlot(editorSlot, { value, update: setValue, connect: setEditor })}
              {revealAt && activePath
                ? (
                    <button aria-label={revealLabel} data-slot="editor-preview-reveal" style={placed({ top: revealAt.top })} title={revealLabel} type="button" onClick={() => revealInPreview(activePath)}>
                      <ScanEye aria-hidden="true" strokeWidth={1.75} />
                    </button>
                  )
                : null}
            </div>
            {status === undefined ? null : <div data-slot="editor-preview-status">{status}</div>}
          </section>
          <section ref={setPreviewPane} aria-label={previewLabel} data-slot="editor-preview-preview">
            {previewSlot === undefined
              ? (
                  <BrowserFrame rulers={rulers} viewport={viewport} url={url} onRulersChange={setRulers} onViewportChange={setViewport}>
                    {renderSlot(children, render)}
                  </BrowserFrame>
                )
              : renderSlot(previewSlot, render)}
            {editor && edit?.path
              ? (
                  <button data-slot="editor-preview-edit" style={placed(edit)} type="button" onClick={() => edit.path && focusInEditor(edit.path)}>
                    <PencilLine aria-hidden="true" strokeWidth={1.75} />
                    <span>{editLabel}</span>
                  </button>
                )
              : null}
          </section>
        </div>
      </Frame>
    </div>
  );
}
