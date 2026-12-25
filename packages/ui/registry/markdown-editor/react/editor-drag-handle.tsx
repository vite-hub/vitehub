"use client";

import { DragHandle } from "@tiptap/extension-drag-handle-react";
import type { Editor } from "@tiptap/react";
import { dragHandleClass, dragHandlePosition, followPlace, selectBlock } from "@vite-hub/ui/editor/core";
import { GripVertical } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "../../button/react/index.ts";

export function EditorDragHandle({ editor }: { editor: Editor }) {
  const current = useRef<number>(undefined);

  useEffect(() => {
    const host = editor.view.dom.parentElement;
    if (!host) return;
    let stop: (() => void) | undefined;
    const attach = () => {
      const root = host.querySelector<HTMLElement>('[data-part="editor-drag-handle-button"]')?.parentElement;
      if (!root || stop) return;
      root.setAttribute("data-slot", "editor-drag-handle");
      stop = followPlace(root);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(host, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      stop?.();
    };
  }, [editor]);

  return (
    <DragHandle editor={editor} className="vh-editor-drag-handle" computePositionConfig={dragHandlePosition} onNodeChange={({ pos }) => { current.current = pos; }}>
      <Button
        aria-label="Drag to move, or press to select the block"
        data-part="editor-drag-handle-button"
        size="sm"
        variant="ghost"
        className={dragHandleClass(undefined)}
        icon={<GripVertical aria-hidden="true" data-slot="icon" width="1em" height="1em" />}
        onClick={() => selectBlock(editor, current.current)}
      />
    </DragHandle>
  );
}
