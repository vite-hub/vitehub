import { useRef, useState } from "react";
import { DeviceFrame, DeviceFrameToolbar } from "../../.generated/react/components/vitehub/device-frame/index.ts";
import type { DeviceFrameExposed, DeviceFrameSize } from "../../.generated/react/components/vitehub/device-frame/types.ts";

const fixed: DeviceFrameSize = { on: true, id: "ipad", width: 820, height: 1180, zoom: 0.25 };
const bands = [{ label: "Small", width: 320 }, { label: "Medium", width: 768 }];
const box = { display: "flex", flexDirection: "column", height: "22rem" } as const;

export function DeviceFrameStatesExample() {
  const frame = useRef<DeviceFrameExposed>(null);
  const [asked, setAsked] = useState(0);
  return (
    <div data-slot="example-device-frame-states">
      <div data-slot="example-free" style={box}>
        <DeviceFrame
          ref={frame}
          breakpoints={bands}
          defaultValue={{ on: true, zoom: 0.5 }}
          insetBottom={24}
          rulers
          storageKey="frameworks:device-frame"
          toolbar={(
            <DeviceFrameToolbar
              label="Screen"
              start={<span data-slot="example-start">Start</span>}
              end={<span data-slot="example-end">End</span>}
              device-icon={({ kind }) => <span data-slot="example-kind">{kind}</span>}
              rotate-icon={<span>R</span>}
              close-icon={<span>C</span>}
            />
          )}
        >
          <p>Free</p>
        </DeviceFrame>
        <div>
          <button data-slot="example-rotate" type="button" onClick={() => frame.current?.rotate()}>Rotate from outside</button>
          <button data-slot="example-fit" type="button" onClick={() => frame.current?.fit()}>Fit from outside</button>
        </div>
      </div>
      <div data-slot="example-refused" style={box}>
        <DeviceFrame value={fixed} onValueChange={() => setAsked((count) => count + 1)}><p>Refused</p></DeviceFrame>
        <p data-slot="example-asked">{`Asked ${asked}`}</p>
      </div>
      <div data-slot="example-off" style={box}>
        <DeviceFrame defaultValue={{ on: true }} disabled rulers><p>Off</p></DeviceFrame>
      </div>
    </div>
  );
}
