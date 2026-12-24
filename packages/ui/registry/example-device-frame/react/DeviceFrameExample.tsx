import { useState } from "react";
import { DeviceFrame } from "../../device-frame/react/index.ts";
import type { DeviceFrameSize } from "../../device-frame/types.ts";

export function DeviceFrameExample() {
  const [size, setSize] = useState<DeviceFrameSize>({ on: true, id: "iphone", width: 393, height: 852, zoom: null });

  return (
    <div data-slot="example-device-frame" style={{ display: "flex", flexDirection: "column", height: "32rem" }}>
      <DeviceFrame value={size} onValueChange={setSize}>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", height: "100%", padding: "1.5rem", fontSize: "0.875rem" }}>
          <p style={{ margin: 0, fontWeight: 500 }}>{`${size.width} × ${size.height}`}</p>
          <p style={{ margin: 0 }}>This page gets exactly that many CSS pixels, so its media queries see the device.</p>
        </div>
      </DeviceFrame>
      {size.on ? null : <button data-slot="example-device-frame-on" style={{ alignSelf: "flex-start", margin: "0.75rem" }} type="button" onClick={() => setSize({ ...size, on: true })}>Device mode</button>}
    </div>
  );
}
