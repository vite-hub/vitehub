import type {
  CodeViewItem,
  CodeViewLineSelection,
  CodeViewOptions,
  DiffLineAnnotation,
  FileContents,
  FileDiffMetadata,
  FileDiffOptions,
  FileOptions,
  LineAnnotation,
  SelectedLineRange,
  UnresolvedFileOptions,
} from "@vite-hub/ui/diffs";

export interface CodeViewProps {
  items: readonly CodeViewItem<unknown>[];
  options?: CodeViewOptions<unknown, unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: CodeViewLineSelection | null;
}

export interface PatchDiffProps {
  patch: string;
  lineAnnotations?: DiffLineAnnotation<unknown>[];
  options?: FileDiffOptions<unknown, unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}

export interface PatchDiffSlots {
  default?: () => unknown;
}

export interface MultiFileDiffProps {
  oldFile: FileContents | null;
  newFile: FileContents | null;
  lineAnnotations?: DiffLineAnnotation<unknown>[];
  options?: FileDiffOptions<unknown, unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}

export interface FileDiffProps {
  fileDiff: FileDiffMetadata;
  lineAnnotations?: DiffLineAnnotation<unknown>[];
  options?: FileDiffOptions<unknown, unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}

export interface FileViewProps {
  file: FileContents;
  lineAnnotations?: LineAnnotation<unknown>[];
  options?: FileOptions<unknown, unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}

export interface UnresolvedFileProps {
  file: FileContents;
  lineAnnotations?: DiffLineAnnotation<unknown>[];
  options?: UnresolvedFileOptions<unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}
