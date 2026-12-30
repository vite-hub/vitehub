"use client";

import "../connection-status-example.css";
import { useState } from "react";
import { Button } from "../../button/react/index.ts";
import { ConnectionStatus, ConnectionStatusIndicator, ConnectionStatusLabel } from "../../connection-status/react/index.ts";

export function ConnectionStatusExample() {
  const [online, setOnline] = useState(true);
  return (
    <div data-slot="example-connection-status" className="example-connection-status">
      <ConnectionStatus status="connecting" />
      <ConnectionStatus status="connected" />
      <ConnectionStatus status="connected">
        {({ state }) => (
          <>
            <ConnectionStatusIndicator />
            <ConnectionStatusLabel>{state === "connected" ? "Live" : state}</ConnectionStatusLabel>
          </>
        )}
      </ConnectionStatus>
      <ConnectionStatus status={online ? "connected" : "disconnected"} />
      <div data-slot="example-connection-status-actions"><Button size="sm" label={online ? "Disconnect" : "Connect"} onClick={() => setOnline(!online)} /></div>
    </div>
  );
}
