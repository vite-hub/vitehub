"use client";

import { useState } from "react";
import { Button } from "../../button/react/index.ts";
import { SyncStatus, SyncStatusIndicator, SyncStatusLabel } from "../../sync-status/react/index.ts";
import type { SyncStatusValue } from "../../sync-status/react/index.ts";

const order: SyncStatusValue[] = ["synchronizing", "synchronized", "error", "loading"];

export function SyncStatusExample() {
  const [turn, setTurn] = useState(0);
  return (
    <div data-slot="example-sync-status" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "0.5rem" }}>
      <SyncStatus status="loading" />
      <SyncStatus status="synchronizing" />
      <SyncStatus status="synchronized" />
      <SyncStatus status="error" />
      <SyncStatus status="synchronized">
        <SyncStatusIndicator />
        <SyncStatusLabel>Saved 2 min ago</SyncStatusLabel>
      </SyncStatus>
      <SyncStatus status={order[turn % order.length] ?? "loading"} />
      <Button size="sm" label="Next status" onClick={() => setTurn(turn + 1)} />
    </div>
  );
}
