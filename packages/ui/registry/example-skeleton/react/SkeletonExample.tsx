import { Skeleton } from "../../skeleton/react/index.ts";

export function SkeletonExample() {
  return (
    <div data-slot="example-skeleton" style={{ display: "flex", alignItems: "center", gap: "0.75rem", maxWidth: "24rem" }}>
      <Skeleton style={{ width: "2.5rem", height: "2.5rem", borderRadius: "9999px" }} />
      <div data-slot="example-skeleton-lines" style={{ display: "flex", flex: 1, flexDirection: "column", gap: "0.5rem" }}>
        <Skeleton style={{ height: "0.875rem", width: "60%" }} />
        <Skeleton style={{ height: "0.875rem", width: "40%" }} />
      </div>
    </div>
  );
}
