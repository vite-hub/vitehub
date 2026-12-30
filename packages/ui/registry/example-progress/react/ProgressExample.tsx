import { Progress } from "../../progress/react/index.ts";

export function ProgressExample() {
  return (
    <div data-slot="example-progress" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "20rem" }}>
      <Progress value={0.6} label="Upload cover.png" />
      <Progress value={null} label="Deploy" />
      <Progress done label="Sync" />
    </div>
  );
}
