"use client";

import { MarkdownDocument } from "@comark/react";
import { createMarkdownFeed, loadKatex, markdownParser, markdownPresetOptions, mathView } from "@vite-hub/ui/markdown/core";
import type { Katex, MarkdownDocument as ParsedDocument, MarkdownOptions, MarkdownPlugin } from "@vite-hub/ui/markdown/core";
import { plugins as presetOf } from "comark-ui/react/plugins";
import { Suspense, use, useEffect, useMemo, useRef, useState } from "react";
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

type BodyProps = Omit<Props, "options" | "plugins" | "value"> & { source: ParsedDocument | Promise<ParsedDocument> };

// `use` suspends this part alone, so the state of MarkdownString survives and the first parse is not repeated.
function Body({ source, ...rest }: BodyProps) {
  const document = source instanceof Promise ? use(source) : source;
  return <MarkdownDocument {...rest} value={document} />;
}

export default function MarkdownString({ value, components, options, plugins, streaming = false, ...rest }: Props) {
  const parse = useMemo(() => markdownParser(preset, options, plugins), [options, plugins]);
  const withMath = useMemo(() => ({ math: Math, ...components }), [components]);
  const [first] = useState(() => ({ parse, value, streaming, document: parse(value.trim(), { streaming }) }));
  const [document, setDocument] = useState<ParsedDocument>();
  const [failure, setFailure] = useState<{ error: unknown }>();
  const fed = useRef(false);
  const feed = useMemo(() => createMarkdownFeed((result) => {
    setFailure(undefined);
    setDocument(result);
  }, error => setFailure({ error })), []);
  useEffect(() => feed.connect(), [feed]);
  useEffect(() => {
    if (!fed.current && parse === first.parse && value === first.value && streaming === first.streaming) return;
    fed.current = true;
    feed.feed(parse, value, streaming);
  }, [feed, first, parse, value, streaming]);
  if (failure) throw failure.error;
  return (
    <Suspense fallback={<div {...rest}>{value}</div>}>
      <Body {...rest} source={document ?? first.document} components={withMath} streaming={streaming} />
    </Suspense>
  );
}
