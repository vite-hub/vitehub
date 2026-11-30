import type { FileTreeModel, FileTreeOptions } from "@vite-hub/ui/file-tree";

export interface FileTreeProps {
  model?: FileTreeModel;
  options?: Omit<FileTreeOptions, "paths">;
  paths?: readonly string[];
  searchLabel?: string;
  selectedPath?: string;
  defaultSelectedPath?: string;
}

export interface FileTreeEmits {
  "update:selectedPath": [path: string];
}

export interface FileTreeExposed {
  getModel: () => FileTreeModel | undefined;
}
