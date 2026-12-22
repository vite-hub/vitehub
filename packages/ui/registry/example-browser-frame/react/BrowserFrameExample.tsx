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
    <div data-slot="example-browser-frame" style={{ display: "flex", flexDirection: "column", height: "32rem" }}>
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
        <article style={{ display: "flex", flexDirection: "column", fontSize: "0.875rem", gap: "0.75rem", height: "100%", padding: "1.5rem" }}>
          <h2 style={{ fontSize: "1.25rem", fontWeight: 600, margin: 0 }}>Hello</h2>
          <p style={{ margin: 0 }}>This page renders inside the frame. Switch to the phone, or show the rulers to read its width.</p>
        </article>
      </BrowserFrame>
    </div>
  );
}
