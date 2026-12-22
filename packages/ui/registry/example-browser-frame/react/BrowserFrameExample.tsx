import "../browser-frame-example.css";
import { useEffect, useRef, useState } from "react";
import { BrowserFrame } from "../../browser-frame/react/index.ts";
import type { BrowserFrameViewport } from "../../browser-frame/react/index.ts";

export function BrowserFrameExample() {
  const [viewport, setViewport] = useState<BrowserFrameViewport>("desktop");
  const [rulers, setRulers] = useState(true);
  const [loading, setLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function reload() {
    setLoading(true);
    timer.current = setTimeout(() => setLoading(false), 800);
  }

  return (
    <div data-slot="example-browser-frame" className="example-browser-frame">
      <BrowserFrame
        rulers={rulers}
        viewport={viewport}
        controls={["dots", "reload", "address", "viewport", "rulers", "open"]}
        href="https://example.com/blog/hello"
        loading={loading}
        url="example.com/blog/hello"
        onReload={reload}
        onRulersChange={setRulers}
        onViewportChange={setViewport}
      >
        <article className="example-browser-frame-page">
          <h2>Hello</h2>
          <p>This page renders inside the frame. Switch to the phone, or show the rulers to read its width.</p>
        </article>
      </BrowserFrame>
    </div>
  );
}
