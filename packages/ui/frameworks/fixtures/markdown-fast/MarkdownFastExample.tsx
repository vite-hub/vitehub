import { useEffect, useRef, useState } from "react";
import { Markdown } from "../../.generated/react/components/vitehub/markdown/index.ts";
import { whole } from "../markdown-stream/chunks.ts";
import { again, count, counting } from "./counts.ts";
import { slow } from "./slow.ts";

function Probe() {
  useEffect(() => count("mounts"), []);
  return <i data-slot="probe">probe</i>;
}

export function MarkdownFastExample() {
  const [renders, setRenders] = useState(0);
  const [length, setLength] = useState(0);
  const [feeding, setFeeding] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval>>(undefined);

  useEffect(() => () => clearInterval(timer.current), []);

  function start() {
    setFeeding(true);
    let at = 0;
    timer.current = setInterval(() => {
      at = Math.min(whole.length, at + 8);
      setLength(at);
      if (at < whole.length) return;
      clearInterval(timer.current);
      setFeeding(false);
    }, 4);
  }

  return (
    <div data-slot="example-fast" data-feeding={feeding ? "true" : "false"}>
      <button data-slot="example-start" type="button" onClick={start}>Start</button>
      <div data-slot="example-fast-out"><Markdown value={whole.slice(0, length)} streaming={feeding} plugins={slow} /></div>
      <button data-slot="example-again" type="button" onClick={() => setRenders(renders + 1)}>{`Render ${renders}`}</button>
      <div data-slot="example-again-out"><Markdown value={again} components={{ probe: Probe }} plugins={counting} /></div>
    </div>
  );
}
