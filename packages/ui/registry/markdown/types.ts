import type { Component } from "vue";
import type { MarkdownOptions, MarkdownPlugins, MarkdownValue } from "@vite-hub/ui/markdown";

export type { MarkdownOptions, MarkdownPlugins, MarkdownValue };

export interface MarkdownProps {
  value?: MarkdownValue;
  components?: Record<string, Component>;
  plugins?: MarkdownPlugins;
  options?: MarkdownOptions;
  streaming?: boolean;
}

export interface MarkdownCodeBlockProps {
  language?: string;
  filename?: string;
  numbers?: number | string;
  wrap?: boolean;
  frame?: string;
}

export interface MarkdownImageProps {
  src?: string;
  alt?: string;
  title?: string;
}
