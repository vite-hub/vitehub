"use client";
import { useEffect, useReducer, useRef } from "react";
import type { RefObject } from "react";
import type { PierreView } from "@vite-hub/ui/diffs/core";

export type PierreCore = typeof import("@vite-hub/ui/diffs/core");

export function usePierreView<Input>(create: (core: PierreCore, requestRender: () => void) => PierreView<Input, unknown>, input: Input): RefObject<HTMLElement | null> {
  const host = useRef<HTMLElement>(null);
  const view = useRef<PierreView<Input, unknown>>(undefined);
  const [, requestRender] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    let active = true;
    let created: PierreView<Input, unknown> | undefined;
    void import("@vite-hub/ui/diffs/core").then((core) => {
      if (!active) return;
      created = create(core, requestRender);
      view.current = created;
      requestRender();
    });
    return () => {
      active = false;
      view.current = undefined;
      created?.destroy();
    };
  }, [create]);
  useEffect(() => {
    view.current?.render(host.current, input);
  });
  return host;
}
