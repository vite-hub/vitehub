import { GitBranch, LoaderCircle, Search } from "lucide-react";
import { Marker, MarkerContent, MarkerIcon, MarkerSeparator } from "../../marker/react/index.ts";

export function MarkerExample() {
  return (
    <div data-slot="example-marker" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "28rem" }}>
      <Marker>
        <MarkerIcon><GitBranch /></MarkerIcon>
        <MarkerContent>Switched to fix/frozen-lockfile</MarkerContent>
      </Marker>
      <Marker role="status">
        <MarkerIcon><LoaderCircle /></MarkerIcon>
        <MarkerContent>Thinking...</MarkerContent>
      </Marker>
      <MarkerSeparator>
        <MarkerContent>Conversation compacted</MarkerContent>
      </MarkerSeparator>
      <Marker variant="outline">
        <MarkerIcon><Search /></MarkerIcon>
        <MarkerContent>Explored 4 files</MarkerContent>
      </Marker>
      <Marker render={({ props, children }) => <a {...props} href="#latest">{children}</a>}>
        <MarkerContent>Jump to the latest message</MarkerContent>
      </Marker>
    </div>
  );
}
