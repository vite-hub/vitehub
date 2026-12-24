"use client";

import { MarkdownDocument } from "@comark/react";
import { createMarkdownFeed, loadKatex, markdownParser, markdownPresetOptions, mathView } from "@vite-hub/ui/markdown/core";
import type { Katex, MarkdownDocument as ParsedDocument, MarkdownOptions, MarkdownPlugin } from "@vite-hub/ui/markdown/core";
import { plugins as presetOf } from "comark-ui/react/plugins";
import { useEffect, useMemo, useState } from "react";
import type { ComponentProps, ComponentType } from "react";

const preset = presetOf(markdownPresetOptions);

function Math({ content = "", className = "" }: { content?: string; className?: string }) {
  const [katex, setKatex] = useState<Katex>();
  useEffect(() => {
    let active = true;
    loadKatex().then(module => active && setKatex(() => module)).catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const { block, html } = mathView(katex, content, className);
  if (html === undefined) return block ? <pre className="vh-math-fallback">{content}</pre> : <code className="vh-math-fallback">{content}</code>;
  return block ? <div className={className} dangerouslySetInnerHTML={{ __html: html }} /> : <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

type Props = Omit<ComponentProps<typeof MarkdownDocument>, "components" | "value"> & {
  value: string;
  components: Record<string, ComponentType<any>>;
  plugins?: MarkdownPlugin[];
  options?: MarkdownOptions;
};

export default function MarkdownString({ value, components, options, plugins, streaming = false, ...rest }: Props) {
  const parse = useMemo(() => markdownParser(preset, options, plugins), [options, plugins]);
  const withMath = useMemo(() => ({ math: Math, ...components }), [components]);
  const [document, setDocument] = useState<ParsedDocument>();
  const [failure, setFailure] = useState<{ error: unknown }>();
  const feed = useMemo(() => createMarkdownFeed((result) => {
    setFailure(undefined);
    setDocument(result);
  }, error => setFailure({ error })), []);
  useEffect(() => feed.connect(), [feed]);
  useEffect(() => feed.feed(parse, value, streaming), [feed, parse, value, streaming]);
  if (failure) throw failure.error;
  if (!document) return <div {...rest}>{value}</div>;
  return <MarkdownDocument {...rest} value={document} components={withMath} streaming={streaming} />;
}
