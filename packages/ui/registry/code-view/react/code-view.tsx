"use client";
import "../../core/vitehub.css";
import "../code-view.css";
import { createElement } from "react";
import type { HTMLAttributes } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { CodeViewProps as CodeViewContract, FileDiffProps as FileDiffContract, FileViewProps as FileViewContract, MultiFileDiffProps as MultiFileDiffContract, PatchDiffProps as PatchDiffContract, PatchDiffSlots, UnresolvedFileProps as UnresolvedFileContract } from "../types.ts";
import { usePierreView, useStableHandlers } from "./pierre.tsx";
import type { PierreCore } from "./pierre.tsx";

type Host = Omit<HTMLAttributes<HTMLElement>, "children">;

export type CodeViewProps = ReactProps<CodeViewContract> & Host;
export type FileDiffProps = ReactProps<FileDiffContract> & Host;
export type FileViewProps = ReactProps<FileViewContract> & Host;
export type MultiFileDiffProps = ReactProps<MultiFileDiffContract> & Host;
export type PatchDiffProps = ReactProps<PatchDiffContract, never, PatchDiffSlots> & Host;
export type UnresolvedFileProps = ReactProps<UnresolvedFileContract> & Host;

const hostTag = "diffs-container";
const createCodeView = (core: PierreCore) => core.createPierreCodeView();
const createDiff = (core: PierreCore, requestRender: () => void) => core.createPierreDiff(requestRender);
const createFile = (core: PierreCore, requestRender: () => void) => core.createPierreFile(requestRender);
const createUnresolvedFile = (core: PierreCore, requestRender: () => void) => core.createPierreUnresolvedFile(requestRender);

export function CodeView({ items, options, scrollToSelectedLines = false, selectedLines, ...rest }: CodeViewProps) {
  const ref = usePierreView(createCodeView, { items, options: useStableHandlers(options), scrollToSelectedLines, selectedLines });
  return createElement("div", { ...rest, "data-slot": "code-view", ref });
}

export function FileDiff({ fileDiff, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, ...rest }: FileDiffProps) {
  const ref = usePierreView(createDiff, { fileDiff, lineAnnotations, options: useStableHandlers(options), scrollToSelectedLines, selectedLines });
  return createElement(hostTag, { ...rest, "data-slot": "file-diff", ref });
}

export function FileView({ file, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, ...rest }: FileViewProps) {
  const ref = usePierreView(createFile, { file, lineAnnotations, options: useStableHandlers(options), scrollToSelectedLines, selectedLines });
  return createElement(hostTag, { ...rest, "data-slot": "file-view", ref });
}

export function MultiFileDiff({ oldFile, newFile, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, ...rest }: MultiFileDiffProps) {
  const ref = usePierreView(createDiff, { lineAnnotations, newFile, oldFile, options: useStableHandlers(options), scrollToSelectedLines, selectedLines });
  return createElement(hostTag, { ...rest, "data-slot": "multi-file-diff", ref });
}

export function PatchDiff({ patch, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, children, ...rest }: PatchDiffProps) {
  const ref = usePierreView(createDiff, { lineAnnotations, options: useStableHandlers(options), patch, scrollToSelectedLines, selectedLines });
  return createElement(hostTag, { ...rest, "data-slot": "patch-diff", ref }, children);
}

export function UnresolvedFile({ file, lineAnnotations, options, scrollToSelectedLines = false, selectedLines, ...rest }: UnresolvedFileProps) {
  const ref = usePierreView(createUnresolvedFile, { file, lineAnnotations, options: useStableHandlers(options), scrollToSelectedLines, selectedLines });
  return createElement(hostTag, { ...rest, "data-slot": "unresolved-file", ref });
}
