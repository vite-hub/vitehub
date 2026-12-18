import type { DiffLineAnnotation, SelectedLineRange } from "@vite-hub/ui/diffs";

export interface ReviewDiffFile {
  path: string;
  patch?: string;
  status?: string;
  previousPath?: string;
}

export interface ReviewDiffGroupFile {
  path: string;
  hunks?: readonly number[];
}

export interface ReviewDiffGroup {
  id: string;
  title: string;
  summary?: string;
  files: readonly ReviewDiffGroupFile[];
}

export type ReviewDiffSelectedLines = Record<string, SelectedLineRange | null>;

export interface ReviewDiffProps {
  files: readonly ReviewDiffFile[];
  groups?: readonly ReviewDiffGroup[];
  annotations?: Record<string, DiffLineAnnotation<unknown>[]>;
  selectedLines?: ReviewDiffSelectedLines;
  defaultSelectedLines?: ReviewDiffSelectedLines;
  collapseAbove?: number;
  otherLabel?: string;
  noPatchLabel?: string;
}

export interface ReviewDiffEmits {
  "update:selectedLines": [selectedLines: ReviewDiffSelectedLines];
}

export interface ReviewDiffSlots {
  "group-header"?: (props: { group: ReviewDiffGroup }) => unknown;
  "file-header"?: (props: { file: ReviewDiffFile; additions: number; deletions: number }) => unknown;
  annotation?: (props: { file: ReviewDiffFile; annotation: DiffLineAnnotation<unknown> }) => unknown;
  chevron?: () => unknown;
}
