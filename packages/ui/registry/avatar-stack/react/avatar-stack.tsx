"use client";

import "../../core/vitehub.css";
import "../avatar-stack.css";
import { rollNumber } from "@vite-hub/ui/motion";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, HTMLAttributes } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import { initials } from "../initials.ts";
import type { AvatarStackProps as AvatarStackContract } from "../types.ts";

export type AvatarStackProps = ReactProps<AvatarStackContract> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

function Count({ value }: { value: number }) {
  const element = useRef<HTMLSpanElement>(null);
  const [seed] = useState(value);
  useEffect(() => {
    if (element.current) rollNumber(element.current, value);
  }, [value]);
  return <span ref={element} data-slot="roll-number" style={{ fontVariantNumeric: "tabular-nums" }}>{seed}</span>;
}

function colorOf(color: string): CSSProperties & { "--vh-avatar-color": string } {
  return { "--vh-avatar-color": color };
}

export function AvatarStack({ people, max = 3, size = "md", variant = "solid", ...rest }: AvatarStackProps) {
  const seen = new Set<string>();
  const unique = people.filter((person) => !seen.has(person.id) && seen.add(person.id));
  const most = max === null ? Number.POSITIVE_INFINITY : Math.max(2, max);
  const shown = unique.length > most ? unique.slice(0, most - 1) : unique;
  const hidden = unique.slice(shown.length);
  return (
    <div {...rest} data-slot="avatar-stack" data-size={size} data-variant={variant} role="group" aria-label={`${unique.length} ${unique.length === 1 ? "person" : "people"}: ${unique.map((person) => person.name).join(", ")}`}>
      {shown.map((person) => (
        <span key={person.id} data-slot="avatar-stack-item" aria-hidden="true" title={person.name} style={person.color ? colorOf(person.color) : undefined}>
          {person.image ? <img data-slot="avatar-stack-image" alt="" src={person.image} /> : <span data-slot="avatar-stack-fallback">{initials(person.name)}</span>}
        </span>
      ))}
      {hidden.length ? <span data-slot="avatar-stack-count" aria-hidden="true" title={hidden.map((person) => person.name).join(", ")}>+<Count value={hidden.length} /></span> : null}
    </div>
  );
}
