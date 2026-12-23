import "../../../kit/src/styles/tokens.css";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { PatchDiff } from "../.generated/react/components/vitehub/code-view/index.ts";
import { FileTree } from "../.generated/react/components/vitehub/file-tree/index.ts";
import { counts, decorations, patchOf, paths, sorts } from "./pierre-counts.ts";

const shown = new URLSearchParams(location.search).get("case") ?? "handler";

function App() {
  const [turn, setTurn] = useState(0);
  const [name, setName] = useState("large.ts");
  const [sort, setSort] = useState(0);
  const [decoration, setDecoration] = useState(0);
  counts.parentRenders += 1;
  Object.assign(window, { rename: () => setName("renamed.ts"), rerender: () => setTurn(turn + 1), swapDecoration: () => setDecoration(1), swapSort: () => setSort(1) });
  if (shown === "tree")
    return (
      <FileTree
        paths={paths}
        style={{ height: "300px" }}
        options={{
          composition: { contextMenu: { enabled: true, onOpen: () => { counts.opened = turn; }, render: () => document.createElement("div") } },
          initialExpandedPaths: ["src"],
          initialExpansion: "closed",
          onSelectionChange: () => { counts.selected = turn; },
          renderRowDecoration: decorations[decoration],
          search: true,
          sort: sorts[sort],
        }}
      />
    );
  const extra = shown === "render"
    ? { renderHeaderPrefix: () => undefined }
    : shown === "parse"
      ? { parseDiffOptions: { context: 3, headerOptions: { includeIndex: false } } }
      : {};
  return (
    <div style={{ height: "400px", overflow: "auto" }} id="scroller">
      <PatchDiff patch={patchOf(name)} lineAnnotations={[]} selectedLines={{ end: 7, side: "additions", start: 5 }} options={{ diffStyle: "unified", onLineClick: () => { counts.clicks += 1; }, ...extra }} />
    </div>
  );
}

const root = createRoot(document.querySelector("#app")!);
root.render(<StrictMode><App /></StrictMode>);
Object.assign(window, { unmount: () => root.unmount() });
