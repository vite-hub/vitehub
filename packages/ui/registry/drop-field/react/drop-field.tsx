"use client";

import "../../core/vitehub.css";
import "../drop-field.css";
import { createDropField } from "../../../src/motion/create-drop-field.ts";
import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, LabelHTMLAttributes, Ref } from "react";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { assignRef } from "../../core/react/refs.ts";
import type { DropFieldEmits, DropFieldProps as DropFieldContract, DropFieldSlots } from "../types.ts";

export type DropFieldProps = ReactProps<DropFieldContract, DropFieldEmits, DropFieldSlots> & Omit<LabelHTMLAttributes<HTMLLabelElement>, "children" | "onSelect"> & { ref?: Ref<HTMLLabelElement> };

export function DropField({ accept, multiple = false, disabled = false, label = "Drop files to upload", description = "or click to browse", children, onSelect, ref, ...rest }: DropFieldProps) {
  const root = useRef<HTMLLabelElement>(null);
  const [over, setOver] = useState(false);
  const latest = useRef({ disabled, multiple, onSelect });
  latest.current = { disabled, multiple, onSelect };
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const field = createDropField(element, {
      accepts: (event) => !latest.current.disabled && [...event.dataTransfer?.types ?? []].includes("Files"),
      onFiles: (files) => {
        if (files.length) latest.current.onSelect?.({ files: latest.current.multiple ? files : files.slice(0, 1) });
      },
    });
    const watcher = new MutationObserver(() => setOver(element.dataset.over !== undefined));
    watcher.observe(element, { attributeFilter: ["data-over"] });
    return () => {
      watcher.disconnect();
      field.destroy();
    };
  }, []);
  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...event.target.files ?? []];
    event.target.value = "";
    if (files.length) onSelect?.({ files });
  };

  return (
    <label
      {...rest}
      ref={(next) => {
        root.current = next;
        assignRef(ref, next);
      }}
      data-slot="drop-field"
      data-focus-ring=""
      data-disabled={disabled ? "" : undefined}
    >
      <input data-slot="drop-field-input" type="file" accept={accept} multiple={multiple} disabled={disabled} onChange={pick} />
      {children === undefined
        ? (
            <>
              <span data-slot="drop-field-label">{over ? "Release to upload" : label}</span>
              {description ? <span data-slot="drop-field-description">{description}</span> : null}
            </>
          )
        : renderSlot(children, { over })}
    </label>
  );
}
