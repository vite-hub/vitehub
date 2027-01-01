"use client";

import "../../core/vitehub.css";
import "../hold-to-delete.css";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { HTMLAttributes, Ref } from "react";
import { createHoldToDelete } from "../../../src/motion/hold-to-delete.ts";
import type { HoldToDelete as HoldToDeleteHandle } from "../../../src/motion/hold-to-delete.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { HoldToDeleteEmits, HoldToDeleteExposed, HoldToDeleteProps as HoldToDeleteContract, HoldToDeleteSlots, HoldToDeleteStatus } from "../types.ts";

export type HoldToDeleteProps = ReactProps<HoldToDeleteContract, HoldToDeleteEmits, HoldToDeleteSlots> & Omit<HTMLAttributes<HTMLButtonElement>, "children" | "onChange" | "onError"> & { ref?: Ref<HoldToDeleteExposed> };

export function HoldToDelete({ commit, confirm, item, label = "Hold to delete", undoLabel = "Undo", undoFor = 5000, icon, onDelete, onUndo, onError, onChange, ref, ...rest }: HoldToDeleteProps) {
  const [status, setStatus] = useState<HoldToDeleteStatus>("idle");
  const root = useRef<HTMLButtonElement>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLSpanElement>(null);
  const can = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const hold = useRef<HoldToDeleteHandle>(undefined);
  const latest = useRef({ commit, confirm, item, label, undoLabel, undoFor, onDelete, onUndo, onError, onChange });
  latest.current = { commit, confirm, item, label, undoLabel, undoFor, onDelete, onUndo, onError, onChange };
  useImperativeHandle(ref, () => ({ undo: () => hold.current?.undo() }), []);
  useEffect(() => {
    if (!root.current || !fill.current || !content.current || !can.current || !text.current) return;
    const made = createHoldToDelete(root.current, {
      get commit() {
        return latest.current.commit;
      },
      get confirm() {
        return latest.current.confirm;
      },
      parts: { fill: fill.current, content: content.current, icon: can.current, text: text.current },
      item: () => latest.current.item?.(),
      label: latest.current.label,
      onDelete: () => latest.current.onDelete?.(),
      onError: (error) => latest.current.onError?.({ error }),
      onState: (next) => {
        setStatus(next);
        latest.current.onChange?.({ status: next });
      },
      onUndo: () => latest.current.onUndo?.(),
      undoFor: latest.current.undoFor,
      undoLabel: latest.current.undoLabel,
    });
    hold.current = made;
    return () => made.destroy();
  }, []);

  return (
    <button {...rest} ref={root} data-slot="hold-to-delete" type="button" data-status={status} data-icon-only={label ? undefined : ""}>
      <span ref={fill} />
      <span ref={content}>
        <span ref={can} aria-hidden="true" data-part="icon">
          {icon ?? (
            <svg data-part="can" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" viewBox="0 0 24 24" width="16">
              <g data-part="lid"><path d="M3 6h18" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></g>
              <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
            </svg>
          )}
        </span>
        <span ref={text} />
      </span>
    </button>
  );
}
