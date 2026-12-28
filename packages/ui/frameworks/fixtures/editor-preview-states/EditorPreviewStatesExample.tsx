import type { Editor } from "@tiptap/core";
import { createElement, useEffect, useRef, useState } from "react";
import type { BrowserFrameViewport } from "../../.generated/react/components/vitehub/browser-frame/index.ts";
import { EditorPreview } from "../../.generated/react/components/vitehub/editor-preview/index.ts";
import type { EditorPreviewExposed } from "../../.generated/react/components/vitehub/editor-preview/index.ts";
import { MarkdownEditor } from "../../.generated/react/components/vitehub/markdown-editor/index.ts";

const blocks = (value: string) => value.split(/\n{2,}/).map(block => block.trim()).filter(Boolean).map((block) => {
  const level = block.match(/^#+/)?.[0].length ?? 0;
  return { tag: level ? `h${level}` : "p", text: block.replace(/^#+\s*/, "") };
});
const page = (value: string) => `<body>${blocks(value).map((block, index) => `<p data-source-path="${index}" tabindex="0">${block.text}</p>`).join("")}</body>`;

function Link({ editor, connect }: { editor: Editor; connect: (editor: Editor) => void }) {
  useEffect(() => connect(editor), [editor, connect]);
  return null;
}

export function EditorPreviewStatesExample() {
  const [markdown, setMarkdown] = useState("# Title\n\nFirst.\n\n## Part\n\nSecond.\n\nThird.\n");
  const [hovered, setHovered] = useState<string>();
  const [active, setActive] = useState<string>();
  const [viewport, setViewport] = useState<BrowserFrameViewport>("desktop");
  const [rulers, setRulers] = useState(false);
  const [frameLast, setFrameLast] = useState("1");
  const [custom, setCustom] = useState("Alpha\n\nBeta\n");
  const [windowed, setWindowed] = useState(false);
  const [switched, setSwitched] = useState<string>();
  const bound = useRef<EditorPreviewExposed>(null);
  const shown = blocks(markdown);
  return (
    <div data-slot="example-editor-preview-states" style={{ maxWidth: "64rem" }}>
      <div data-slot="example-bound">
        <div style={{ display: "grid", height: "24rem" }}>
          <EditorPreview ref={bound} value={markdown} onValueChange={setMarkdown} activePath={active} onActivePathChange={setActive} hoveredPath={hovered} onHoveredPathChange={setHovered} rulers={rulers} onRulersChange={setRulers} viewport={viewport} onViewportChange={setViewport} url="example.com/bound" windowUrl="notes.example.com/bound" status={`${shown.length} blocks`}>
            <article>{shown.map((block, index) => createElement(block.tag, { key: index, "data-source-path": index, tabIndex: 0 }, block.text))}</article>
          </EditorPreview>
        </div>
        <output data-slot="example-bound-state">{JSON.stringify({ markdown, hovered: hovered ?? null, active: active ?? null, viewport, rulers })}</output>
        <button data-slot="example-reveal" type="button" onClick={() => bound.current?.revealInPreview("1")}>Reveal 1</button>
        <button data-slot="example-focus" type="button" onClick={() => bound.current?.focusInEditor("3")}>Focus 3</button>
      </div>
      <div data-slot="example-frame">
        <div style={{ display: "grid", height: "24rem" }}>
          <EditorPreview defaultValue={"One\n\nTwo\n\nThree\n"} defaultHoveredPath="1" defaultActivePath="2" defaultViewport="mobile" defaultRulers onHoveredPathChange={path => setFrameLast(String(path))}>
            {({ value }) => <iframe srcDoc={page(value)} title="Page" style={{ border: 0, height: "12rem", width: "100%" }} />}
          </EditorPreview>
        </div>
        <output data-slot="example-frame-last">{frameLast}</output>
      </div>
      <div data-slot="example-custom">
        <div style={{ display: "grid", height: "24rem" }}>
          <EditorPreview
            value={custom}
            onValueChange={setCustom}
            editor={({ value, update, connect }) => <MarkdownEditor value={value} onValueChange={update}>{({ editor }) => <Link connect={connect} editor={editor} />}</MarkdownEditor>}
            preview={({ value }) => <div>{blocks(value).map((block, index) => <p key={index} data-source-path={index}>{block.text}</p>)}</div>}
          />
        </div>
        <output data-slot="example-custom-value">{JSON.stringify(custom)}</output>
      </div>
      <div data-slot="example-switch">
        <div style={{ display: "grid", height: "24rem" }}>
          <EditorPreview defaultValue={"Left\n\nRight\n"} windowUrl={windowed ? "notes.example.com/switch" : undefined} onActivePathChange={setSwitched}>
            {({ value }) => <div>{blocks(value).map((block, index) => <p key={index} data-source-path={index}>{block.text}</p>)}</div>}
          </EditorPreview>
        </div>
        <output data-slot="example-switch-active">{switched ?? ""}</output>
        <button data-slot="example-switch-window" type="button" onClick={() => setWindowed(!windowed)}>Window</button>
      </div>
    </div>
  );
}
