"use client";

import { createCodeHighlight, plainCodeLines } from "../../../src/internal/highlight-core.ts";
import type { HighlightedLine } from "../../../src/internal/highlight-core.ts";
import { useEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

function styleOf(style: Record<string, string> | undefined): CSSProperties | undefined {
  const css: CSSProperties = {};
  return style && Object.assign(css, style);
}

function lineNode(line: HighlightedLine, index: number): ReactNode {
  const [first] = line;
  if (line.length === 1 && first && !first.style) return <span key={index}>{first.content}</span>;
  return <span key={index}>{line.map((token, position) => <span key={position} style={styleOf(token.style)}>{token.content}</span>)}</span>;
}

export function useHighlightedCode(code: string, language: string): ReactNode[] {
  const [lines, setLines] = useState(() => plainCodeLines(code, language));
  const [highlight] = useState(() => createCodeHighlight(setLines));
  useEffect(() => {
    highlight.set(code, language);
    return highlight.cancel;
  }, [highlight, code, language]);
  return useMemo(() => lines.map(lineNode), [lines]);
}
