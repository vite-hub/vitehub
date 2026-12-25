"use client";

import "../../core/vitehub.css";
import "../document-editor.css";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import type { HTMLAttributes, ReactNode } from "react";
import { useModel, renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { DocumentHeader } from "../../document-header/react/index.ts";
import type { DocumentEditorEmits, DocumentEditorMode, DocumentEditorProps as DocumentEditorContract, DocumentEditorSlots } from "../types.ts";

export type DocumentEditorProps = Omit<ReactProps<DocumentEditorContract, DocumentEditorEmits, DocumentEditorSlots>, "title"> & { title?: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title" | "defaultValue">;

export function DocumentEditor({
  value,
  defaultValue,
  title,
  mode: controlledMode,
  defaultMode = "rich",
  sourceToggle,
  expanded,
  defaultExpanded,
  modeLabel = "Editor",
  richLabel = "Visual",
  sourceLabel = "Markdown",
  onValueChange,
  onModeChange,
  onExpandedChange,
  eyebrow,
  actions,
  properties,
  more,
  toolbar,
  body,
  source,
  children,
  ...rest
}: DocumentEditorProps) {
  const [markdown, setMarkdown] = useModel(value, defaultValue ?? "", onValueChange);
  const [mode, setMode] = useModel<DocumentEditorMode>(controlledMode, defaultMode, onModeChange);

  function chooseMode(next: string | null) {
    if ((next === "rich" || next === "source") && next !== mode) setMode(next);
  }

  return (
    <div {...rest} data-slot="document-editor" data-mode={mode}>
      {(title || eyebrow !== undefined || actions !== undefined || properties !== undefined || more !== undefined) && (
        <DocumentHeader title={title} expanded={expanded} defaultExpanded={defaultExpanded} onExpandedChange={onExpandedChange} eyebrow={eyebrow} actions={actions} more={more}>
          {properties}
        </DocumentHeader>
      )}

      {(toolbar !== undefined || sourceToggle) && (
        <div data-slot="document-editor-toolbar">
          {toolbar !== undefined && renderSlot(toolbar, { mode })}
          {sourceToggle && (
            <div data-slot="document-editor-mode">
              <SegmentedControl value={mode} aria-label={modeLabel} onValueChange={chooseMode}>
                <SegmentedControlIndicator />
                <SegmentedControlItem value="rich">{richLabel}</SegmentedControlItem>
                <SegmentedControlItem value="source">{sourceLabel}</SegmentedControlItem>
              </SegmentedControl>
            </div>
          )}
        </div>
      )}

      <div data-slot="document-editor-body">
        {body !== undefined
          ? renderSlot(body, { mode })
          : mode === "source"
            ? source !== undefined
              ? source
              : <textarea value={markdown} onChange={event => setMarkdown(event.target.value)} data-slot="document-editor-source" spellCheck={false} aria-label={sourceLabel} />
            : children}
      </div>
    </div>
  );
}
