"use client";

import { MarkdownClient } from "@comark/react";
import { loadKatex, markdownPlugins, markdownPresetOptions, mathView } from "@vite-hub/ui/markdown/core";
import type { Katex, MarkdownOptions, MarkdownPlugin } from "@vite-hub/ui/markdown/core";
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

type Props = Omit<ComponentProps<typeof MarkdownClient>, "components" | "options" | "plugins" | "value"> & {
  value: string;
  components: Record<string, ComponentType<any>>;
  plugins?: MarkdownPlugin[];
  options?: MarkdownOptions;
};

export default function MarkdownString({ components, options, plugins, ...rest }: Props) {
  const parserPlugins = useMemo(() => markdownPlugins(preset, plugins), [plugins]);
  const parserOptions = useMemo(() => ({ ...options, registerDefaultPlugins: false }), [options]);
  const withMath = useMemo(() => ({ math: Math, ...components }), [components]);
  return <MarkdownClient {...rest} components={withMath} options={parserOptions} plugins={parserPlugins} />;
}
