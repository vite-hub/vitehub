"use client";
import { useEffect, useReducer, useRef, useState } from "react";
import type { RefObject } from "react";
import type { PierreView } from "@vite-hub/ui/diffs/core";

export type PierreCore = typeof import("@vite-hub/ui/diffs/core");
type Handler = (...values: unknown[]) => unknown;

export function useStableHandlers<Options extends object>(options: Options | undefined): Options | undefined {
  const latest = useRef(options);
  const [handlers] = useState(() => new Map<string, Handler>());
  useEffect(() => {
    latest.current = options;
  });
  if (!options) return options;
  const stable = { ...options };
  for (const [key, value] of Object.entries(options)) {
    if (typeof value !== "function" || !/^on[A-Z]/.test(key)) continue;
    const handler = handlers.get(key) ?? ((...values) => Reflect.get(latest.current ?? {}, key)?.(...values));
    handlers.set(key, handler);
    Reflect.set(stable, key, handler);
  }
  return stable;
}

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
