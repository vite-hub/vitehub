import "../../core/vitehub.css";
import "../skeleton.css";
import type { HTMLAttributes } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { SkeletonProps as SkeletonContract } from "../types.ts";

export type SkeletonProps = ReactProps<SkeletonContract> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export function Skeleton(props: SkeletonProps) {
  return <div {...props} data-slot="skeleton" aria-hidden="true" />;
}
