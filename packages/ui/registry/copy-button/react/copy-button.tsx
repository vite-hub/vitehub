"use client";

import "../../core/vitehub.css";
import "../copy-button.css";
import { Button } from "@ui-sdk/react/button";
import { Check, Copy, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { HTMLAttributes, Ref } from "react";
import { announce, prepareAnnouncer } from "../../core/announce.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { assignRef } from "../../core/react/refs.ts";
import { MorphText, SwapIcon } from "../../motion/react/index.ts";
import { createCopy, createCopyPreload } from "../core.ts";
import type { CopyState, CopyValue } from "../core.ts";
import type { CopyButtonEmits, CopyButtonProps as CopyButtonContract, CopyButtonSlots } from "../types.ts";

export interface UseCopyOptions {
  duration?: number;
}

export interface UseCopyReturn extends CopyState {
  copy: (value: CopyValue) => Promise<boolean>;
}

export function useCopy({ duration }: UseCopyOptions = {}): UseCopyReturn {
  const [state, setState] = useState<CopyState>({ copied: false, failed: false });
  const latest = useRef(duration);
  latest.current = duration;
  const [copier] = useState(() => createCopy(() => latest.current, setState));
  useEffect(() => copier.stop, [copier]);
  return { ...state, copy: copier.copy };
}

export type CopyButtonProps = ReactProps<CopyButtonContract, CopyButtonEmits, CopyButtonSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | "onCopy" | "onError"> & { ref?: Ref<HTMLElement> };

export function CopyButton({ value, label, copyLabel = "Copy", copiedLabel = "Copied", failedLabel = "Copy failed", variant = "ghost", size = "sm", duration = 2_000, preload = false, disabled = false, icon, "copied-icon": copiedIcon, children, onCopy, onError, onClick, onFocus, onPointerEnter, ref, ...rest }: CopyButtonProps) {
  const { copy, copied } = useCopy({ duration });
  const [loading, setLoading] = useState(false);
  const [preloaded] = useState(createCopyPreload);
  const element = useRef<HTMLElement>(null);
  useEffect(() => prepareAnnouncer(element.current), []);
  useEffect(() => preloaded.reset, [preloaded, value]);

  const startPreload = () => {
    if (preload) preloaded.start(value);
  };
  const press = async () => {
    let text = value;
    if (typeof text === "function") {
      const pending = preloaded.take(text);
      text = typeof pending === "string" ? pending : () => pending;
      setLoading(typeof pending !== "string");
    }
    const ok = await copy(text);
    setLoading(false);
    announce(element.current, ok ? copiedLabel : failedLabel, duration);
    if (ok) onCopy?.();
    else onError?.();
  };
  const shown = loading ? "loading" : copied ? "copied" : "copy";
  const labelled = Boolean(label) || children != null;

  return (
    <Button
      {...rest}
      ref={(next: HTMLElement | null) => {
        element.current = next;
        assignRef(ref, next);
      }}
      render={<button data-slot="copy-button" />}
      data-variant={variant}
      data-size={size}
      data-copied={copied ? "" : undefined}
      data-loading={loading ? "" : undefined}
      aria-label={labelled ? undefined : copyLabel}
      disabled={disabled || loading}
      onClick={(event) => {
        onClick?.(event);
        void press();
      }}
      onFocus={(event) => {
        onFocus?.(event);
        startPreload();
      }}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        startPreload();
      }}
    >
      <SwapIcon name={shown} enter={shown === "copy" ? "blur" : "draw"}>
        {({ name }) => {
          if (name === "loading") return <LoaderCircle data-slot="copy-button-icon" data-copy-button-loader="" aria-hidden="true" />;
          if (name === "copied") return copiedIcon ?? <Check data-slot="copy-button-icon" aria-hidden="true" />;
          return icon ?? <Copy data-slot="copy-button-icon" aria-hidden="true" />;
        }}
      </SwapIcon>
      {labelled ? <span data-slot="copy-button-label">{children ?? <MorphText text={copied ? copiedLabel : label ?? ""} />}</span> : null}
    </Button>
  );
}
