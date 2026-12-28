import { useState } from "react";
import { BrowserFrame } from "../../.generated/react/components/vitehub/browser-frame/index.ts";

const box = { display: "flex", flexDirection: "column", height: "18rem" } as const;
const bands = [{ label: "Small", width: 200 }, { label: "Medium", width: 360 }];

export function BrowserFrameStatesExample() {
  const [asked, setAsked] = useState(0);
  const ask = () => setAsked((count) => count + 1);
  return (
    <div data-slot="example-browser-frame-states">
      <div data-slot="example-free" style={box}>
        <BrowserFrame
          breakpoints={bands}
          defaultRulers
          defaultViewport="mobile"
          label="Preview"
          openLabel="Open"
          reloadLabel="Again"
          rulersLabel="Measure"
          url="free.test"
          viewportLabel="Screen"
          start={<span data-slot="example-start">Start</span>}
          actions={<span data-slot="example-actions">Actions</span>}
          end={<span data-slot="example-end">End</span>}
          address-leading={<span data-slot="example-leading">L</span>}
          address-trailing={<span data-slot="example-trailing">T</span>}
        >
          {({ viewport, width }) => <p>{`Free ${viewport} ${width}`}</p>}
        </BrowserFrame>
      </div>
      <div data-slot="example-refused" style={box}>
        <BrowserFrame controls={["viewport", "rulers"]} rulers={false} viewport="desktop" onRulersChange={ask} onViewportChange={ask}>
          <p data-slot="example-asked">{`Asked ${asked}`}</p>
        </BrowserFrame>
      </div>
      <div data-slot="example-bare" style={box}>
        <BrowserFrame controls={[]}><p>Bare</p></BrowserFrame>
      </div>
    </div>
  );
}
