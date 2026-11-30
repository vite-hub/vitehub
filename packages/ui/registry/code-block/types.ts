import type { CopyButtonProps, CopyButtonSlots } from "../copy-button/types.ts";

export type CodeBlockSize = "sm" | "md";
export type CodeBlockTone = "neutral" | "error";
export type CodeBlockLineKind = "added" | "removed" | "highlighted";

export interface CodeBlockProps {
  size?: CodeBlockSize;
  tone?: CodeBlockTone;
}

export interface CodeBlockSlots {
  default?: () => unknown;
}

export interface CodeBlockLineProps {
  kind?: CodeBlockLineKind;
}

export interface CodeBlockLineSlots {
  default?: () => unknown;
}

export interface CodeBlockContentProps {
  lineNumbers?: boolean;
  startLine?: number;
  wrap?: boolean;
}

export interface CodeBlockContentSlots {
  default?: () => unknown;
}

export type CodeBlockCopyButtonProps = CopyButtonProps;
export type CodeBlockCopyButtonSlots = CopyButtonSlots;
