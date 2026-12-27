import { Avatar, AvatarFallback, AvatarImage } from "../../avatar/react/index.ts";

export function AvatarExample() {
  return (
    <div data-slot="example-avatar" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Avatar src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%23646cff'/%3E%3C/svg%3E" alt="ViteHub" fallback="VH" />
      <Avatar size="sm" fallback="AB" />
      <Avatar size="lg">
        <AvatarImage src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%2310b981'/%3E%3C/svg%3E" alt="Team" />
        <AvatarFallback>TM</AvatarFallback>
      </Avatar>
    </div>
  );
}
