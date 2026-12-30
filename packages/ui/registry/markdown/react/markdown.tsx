"use client";

import "../../core/vitehub.css";
import "../markdown.css";
import { MarkdownDocument } from "@comark/react";
import { resolveMarkdownComponents, rejectHtmlPlugin } from "@vite-hub/ui/markdown/core";
import type { MarkdownNodeTransform, MarkdownOptions, MarkdownPlugin, MarkdownValue } from "@vite-hub/ui/markdown/core";
import { criticCss, typesetCss } from "comark-ui";
import { shareTypeset } from "comark-ui/framework";
import { components as lazyComponents } from "comark-ui/react/lazy";
import { lazy, Suspense, useMemo } from "react";
import type { ComponentType, HTMLAttributes } from "react";

export type MarkdownProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  value?: MarkdownValue;
  components?: Record<string, ComponentType<any>>;
  plugins?: MarkdownPlugin[];
  options?: MarkdownOptions;
  streaming?: boolean;
  transformNode?: MarkdownNodeTransform | readonly MarkdownNodeTransform[];
};

const CodeBlock = lazy(() => import("./markdown-code-block.tsx"));
const Image = lazy(() => import("./markdown-image.tsx"));
const StringRenderer = lazy(() => import("./markdown-string.tsx"));

const styles = { __html: typesetCss + criticCss };

function DocumentStyles() {
  return <style data-comark-typeset="" ref={shareTypeset} dangerouslySetInnerHTML={styles} />;
}

function lazyPart(Part: ComponentType<any>): ComponentType<any> {
  const Lazy = (props: Record<string, unknown>) => <Suspense fallback={null}><Part {...props} /></Suspense>;
  return Object.assign(Lazy, { propTypes: { __node: () => null } });
}

const parts = { pre: lazyPart(CodeBlock), img: lazyPart(Image) };
// SAFETY: comark-ui/react/lazy maps tag names to React components, and the one added entry is a component too.
const base = { ...lazyComponents, "typeset-styles": DocumentStyles } as Record<string, ComponentType<any>>;
const defaultResolved = resolveMarkdownComponents(base, parts);

export function Markdown({ value = "", components, plugins, options, streaming = false, className, ...rest }: MarkdownProps) {
  const classes = className ? `${className} vh-typeset vh-typeset-chat` : "vh-typeset vh-typeset-chat";
  const live = streaming ? `${classes} comark-stream` : classes;
  const resolved = useMemo(
    () => (components ? resolveMarkdownComponents(base, { ...parts, ...components }) : defaultResolved),
    [components],
  );
  if (typeof value !== "string") return <MarkdownDocument {...rest} data-slot="markdown" className={live} value={value} components={resolved} streaming={streaming} />;
  rejectHtmlPlugin(plugins);
  return (
    <Suspense fallback={<div {...rest} data-slot="markdown" className={classes}>{value}</div>}>
      <StringRenderer {...rest} data-slot="markdown" className={live} value={value} components={resolved} plugins={plugins} options={options} streaming={streaming} />
    </Suspense>
  );
}
