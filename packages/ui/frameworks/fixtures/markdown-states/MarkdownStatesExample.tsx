import { Component, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { Markdown } from "../../.generated/react/components/vitehub/markdown/index.ts";
import { document, missing, text } from "./document.ts";

class Boundary extends Component<{ children: ReactNode }, { message?: string }> {
  state: { message?: string } = {};
  static getDerivedStateFromError(error: Error) {
    return { message: String(error) };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {}
  render() {
    return this.state.message === undefined ? this.props.children : <p data-slot="example-error">{this.state.message}</p>;
  }
}

function CallerPre({ language, children }: { language?: string; children?: ReactNode }) {
  return <figure data-slot="caller-pre"><figcaption>{language}</figcaption>{children}</figure>;
}

const plugins = [{ name: "html" }];
const components = { pre: CallerPre };

export function MarkdownStatesExample() {
  const [html, setHtml] = useState(false);
  const [broken, setBroken] = useState(false);
  return (
    <div data-slot="example-states">
      <div data-slot="example-document"><Markdown value={document} /></div>
      <div data-slot="example-caller"><Markdown value={text} components={components} /></div>
      <div data-slot="example-still" data-motion="none"><Markdown value={document} /></div>
      <button data-slot="example-missing-button" type="button" onClick={() => setBroken(true)}>Add a missing image</button>
      {broken ? <div data-slot="example-missing"><Markdown value={missing} /></div> : null}
      <button data-slot="example-html-button" type="button" onClick={() => setHtml(true)}>Add the html plugin</button>
      {html ? <div data-slot="example-html"><Boundary><Markdown value={text} plugins={plugins} /></Boundary></div> : null}
    </div>
  );
}
