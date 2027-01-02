"use client";

import "../../core/vitehub.css";
import "../progress.css";
import { createProgress } from "../../../src/motion/create-progress.ts";
import type { Progress as ProgressController } from "../../../src/motion/create-progress.ts";
import { useCallback, useEffect, useRef } from "react";
import type { HTMLAttributes } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { ProgressProps as ProgressContract } from "../types.ts";

export type ProgressProps = ReactProps<ProgressContract> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export function Progress({ value, done = false, label, ...rest }: ProgressProps) {
  const progress = useRef<ProgressController>(undefined);
  const root = useCallback((host: HTMLDivElement) => {
    const created = createProgress(host);
    progress.current = created;
    return () => created.destroy();
  }, []);
  useEffect(() => {
    if (done) progress.current?.done();
    else if (value === undefined) progress.current?.reset();
    else progress.current?.set(value);
  }, [value, done]);
  const now = done ? 100 : typeof value === "number" ? Math.round(Math.max(0, Math.min(1, value)) * 100) : undefined;
  return <div {...rest} ref={root} data-slot="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={now} />;
}
