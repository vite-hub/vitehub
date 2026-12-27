"use client";

import { useState } from "react";
import { RelativeTime } from "../../relative-time/react/index.ts";

const minute = 60_000;
const day = 86_400_000;

export function RelativeTimeExample() {
  const [deploys] = useState(() => {
    const now = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    return [
      { id: "dpl_8f2k", branch: "main", at: now - 4 * minute },
      { id: "dpl_7c1m", branch: "fix/pricing-copy", at: now - 3 * 60 * minute },
      { id: "dpl_6b9q", branch: "main", at: now - 2 * day },
      { id: "dpl_2e5r", branch: "main", at: now - 400 * day },
    ];
  });
  return (
    <ul data-slot="example-relative-time" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "24rem", fontSize: "0.875rem" }}>
      {deploys.map((deploy) => (
        <li key={deploy.id} data-slot="example-relative-time-row" style={{ display: "flex", justifyContent: "space-between", gap: "1rem" }}>
          <span style={{ fontFamily: "var(--font-mono, monospace)" }}>{deploy.branch}</span>
          <RelativeTime at={deploy.at} format="short" />
        </li>
      ))}
    </ul>
  );
}
