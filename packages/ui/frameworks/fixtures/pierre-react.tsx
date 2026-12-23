import "../../../kit/src/styles/tokens.css";
import { FileDiff } from "@pierre/diffs";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { PatchDiff } from "../.generated/react/components/vitehub/code-view/index.ts";

const counts = { cleaned: 0, clicks: 0, made: 0, parentRenders: 0, renders: 0 };
const { cleanUp, render } = FileDiff.prototype;
FileDiff.prototype.render = function (...values) {
  counts.renders += 1;
  if (!made.has(this)) counts.made += 1;
  made.add(this);
  return render.apply(this, values);
};
FileDiff.prototype.cleanUp = function (...values) {
  counts.cleaned += 1;
  return cleanUp.apply(this, values);
};
const made = new WeakSet<object>();

const body = Array.from({ length: 1000 }, (_, line) => `-const before${line} = ${line}\n+const after${line} = ${line + 1}`).join("\n");
const patchOf = (name: string) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,1000 +1,1000 @@\n${body}\n`;

function App() {
  const [turn, setTurn] = useState(0);
  const [name, setName] = useState("large.ts");
  counts.parentRenders += 1;
  Object.assign(window, { rename: () => setName("renamed.ts"), rerender: () => setTurn(turn + 1) });
  return (
    <div style={{ height: "400px", overflow: "auto" }} id="scroller">
      <PatchDiff patch={patchOf(name)} lineAnnotations={[]} selectedLines={{ end: 7, side: "additions", start: 5 }} options={{ diffStyle: "unified", onLineClick: () => { counts.clicks += 1; } }} />
    </div>
  );
}

const root = createRoot(document.querySelector("#app")!);
root.render(<StrictMode><App /></StrictMode>);
Object.assign(window, { counts, unmount: () => root.unmount() });
