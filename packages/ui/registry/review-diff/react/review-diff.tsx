"use client";
import "../../core/vitehub.css";
import "../review-diff.css";
import { ChevronRight } from "lucide-react";
import { memo, useCallback, useId, useMemo, useRef, useState } from "react";
import type { HTMLAttributes } from "react";
import type { DiffLineAnnotation, FileDiffOptions, SelectedLineRange } from "@vite-hub/ui/diffs/core";
import { PatchDiff } from "../../code-view/react/index.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { hasLine, planReviewDiff } from "../plan.ts";
import type { ReviewDiffPart } from "../plan.ts";
import type { ReviewDiffEmits, ReviewDiffProps as Contract, ReviewDiffSlots } from "../types.ts";

export type ReviewDiffProps = ReactProps<Contract, ReviewDiffEmits, ReviewDiffSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

type ItemProps = Pick<ReviewDiffProps, "annotation" | "chevron" | "file-header"> & {
  annotations?: DiffLineAnnotation<unknown>[];
  collapseAbove: number;
  noPatchLabel: string;
  onSelect: (path: string, range: SelectedLineRange) => void;
  part: ReviewDiffPart;
  selectedLines?: SelectedLineRange | null;
};

const ReviewDiffItem = memo(function ReviewDiffItem({ part, annotations, selectedLines, collapseAbove, noPatchLabel, onSelect, "file-header": fileHeader, annotation, chevron }: ItemProps) {
  const bodyId = useId();
  const [open, setOpen] = useState(part.additions + part.deletions <= collapseAbove);
  const shownAnnotations = useMemo(() => (annotations ?? []).filter((item) => hasLine(part, item.side, item.lineNumber)), [annotations, part]);
  const shownSelection = selectedLines && !hasLine(part, selectedLines.side, selectedLines.start) ? null : selectedLines;
  const selectable = selectedLines !== undefined;
  const handleSelect = useCallback((range: SelectedLineRange) => onSelect(part.file.path, range), [onSelect, part.file.path]);
  const options = useMemo<FileDiffOptions<unknown, unknown>>(
    () => selectable ? { disableFileHeader: true, enableGutterUtility: true, onGutterUtilityClick: handleSelect } : { disableFileHeader: true },
    [selectable, handleSelect],
  );
  const { file } = part;
  const header = (
    <>
      {part.patch && <span data-slot="review-diff-chevron" aria-hidden="true">{chevron ?? <ChevronRight />}</span>}
      {fileHeader === undefined
        ? (
            <>
              <span data-slot="review-diff-file-path">{file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}</span>
              {file.status && <span data-slot="review-diff-file-status">{file.status}</span>}
              {part.patch
                ? (
                    <span data-slot="review-diff-file-stats">
                      <span data-slot="review-diff-additions">{`+${part.additions}`}</span>
                      <span data-slot="review-diff-deletions">{`−${part.deletions}`}</span>
                    </span>
                  )
                : <span data-slot="review-diff-file-note">{noPatchLabel}</span>}
            </>
          )
        : renderSlot(fileHeader, { additions: part.additions, deletions: part.deletions, file })}
    </>
  );
  return (
    <div data-slot="review-diff-file" data-status={file.status} data-open={open && part.patch ? "" : undefined}>
      {part.patch
        ? <button data-slot="review-diff-file-header" type="button" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpen(!open)}>{header}</button>
        : <div data-slot="review-diff-file-header">{header}</div>}
      {part.patch && open && (
        <div id={bodyId} data-slot="review-diff-file-body">
          <PatchDiff patch={part.patch} lineAnnotations={shownAnnotations} options={options} selectedLines={shownSelection}>
            {shownAnnotations.map((item, index) => (
              <div key={index} slot={`annotation-${item.side}-${item.lineNumber}`} data-slot="review-diff-annotation">{renderSlot(annotation, { annotation: item, file })}</div>
            ))}
          </PatchDiff>
        </div>
      )}
    </div>
  );
});

export function ReviewDiff({ files, groups, annotations, selectedLines, defaultSelectedLines, collapseAbove = 400, otherLabel = "Other changes", noPatchLabel = "No diff to show for this file.", onSelectedLinesChange, "group-header": groupHeader, "file-header": fileHeader, annotation, chevron, ...rest }: ReviewDiffProps) {
  const sections = useMemo(() => planReviewDiff(files, groups, otherLabel), [files, groups, otherLabel]);
  const [ownLines, setOwnLines] = useState(defaultSelectedLines);
  const lines = selectedLines ?? ownLines;
  const latest = useRef({ lines, onSelectedLinesChange });
  latest.current = { lines, onSelectedLinesChange };
  const select = useCallback((path: string, range: SelectedLineRange) => {
    const next = { ...latest.current.lines, [path]: range };
    setOwnLines(next);
    latest.current.onSelectedLinesChange?.(next);
  }, []);
  return (
    <div {...rest} data-slot="review-diff">
      {sections.map((section, index) => {
        const parts = section.parts.map((part) => (
          <ReviewDiffItem
            key={part.key}
            part={part}
            annotations={annotations?.[part.file.path]}
            selectedLines={lines && (lines[part.file.path] ?? null)}
            collapseAbove={collapseAbove}
            noPatchLabel={noPatchLabel}
            onSelect={select}
            file-header={fileHeader}
            annotation={annotation}
            chevron={chevron}
          />
        ));
        if (!section.group) return <div key={index} data-slot="review-diff-group">{parts}</div>;
        return (
          <section key={index} data-slot="review-diff-group">
            <header data-slot="review-diff-group-header">
              <h3 data-slot="review-diff-group-title">{groupHeader === undefined ? section.group.title : renderSlot(groupHeader, { group: section.group })}</h3>
              {section.group.summary && <p data-slot="review-diff-group-summary">{section.group.summary}</p>}
            </header>
            {parts}
          </section>
        );
      })}
    </div>
  );
}
