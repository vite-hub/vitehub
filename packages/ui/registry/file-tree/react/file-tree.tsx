"use client";
import "../../core/vitehub.css";
import "../file-tree.css";
import { createPierreFileTree } from "@vite-hub/ui/file-tree/core";
import type { PierreFileTreeInput } from "@vite-hub/ui/file-tree/core";
import { createElement, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { HTMLAttributes, Ref } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { FileTreeEmits, FileTreeExposed, FileTreeProps as Contract } from "../types.ts";

export type FileTreeProps = ReactProps<Contract, FileTreeEmits> & Omit<HTMLAttributes<HTMLElement>, "children"> & { ref?: Ref<FileTreeExposed> };

const noPaths: readonly string[] = [];

export function FileTree({ model, options, paths = noPaths, searchLabel = "Search files", selectedPath, defaultSelectedPath, onSelectedPathChange, ref, style, ...rest }: FileTreeProps) {
  const [viewerPath, setViewerPath] = useState(defaultSelectedPath);
  const input: PierreFileTreeInput = {
    label: rest["aria-label"] ?? "Files",
    model,
    options,
    paths,
    searchLabel,
    selectedPath: selectedPath ?? (model && defaultSelectedPath === undefined ? undefined : viewerPath),
  };
  const select = (path: string) => {
    if (!model || defaultSelectedPath !== undefined) setViewerPath(path);
    onSelectedPathChange?.(path);
  };
  const latest = useRef({ input, select });
  const host = useRef<HTMLElement>(null);
  const [view] = useState(() => createPierreFileTree((path) => latest.current.select(path)));
  useEffect(() => {
    latest.current = { input, select };
    view.render(host.current, input);
  });
  useEffect(() => view.destroy, [view]);
  useImperativeHandle(ref, () => ({ getModel: () => view.model(latest.current.input) }), [view]);
  const shown = view.model(input);
  return createElement("file-tree-container", {
    ...rest,
    "data-slot": "file-tree",
    ref: host,
    "style": { "--trees-density-override": shown.getDensityFactor(), "--trees-item-height": `${shown.getItemHeight()}px`, ...style },
  });
}
