"use client";

import { useRef, useState } from "react";
import { FilterSearch } from "../../filter-search/react/index.ts";
import type { ChoicesInputModel, ChoicesInputState } from "../../filter-search/react/index.ts";

const suppliers = ["Acme", "Nordic Parts", "Vakuum AG"];

export function FilterSearchExample() {
  const [text, setText] = useState("");
  const [status, setStatus] = useState<ChoicesInputState>("idle");
  const [error, setError] = useState<Error>();
  const [shown, setShown] = useState(suppliers);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const choices: ChoicesInputModel = {
    text,
    status,
    error,
    setText,
    abort: () => {
      clearTimeout(timer.current);
      setStatus("idle");
    },
    clear: () => {
      clearTimeout(timer.current);
      setText("");
      setError(undefined);
      setStatus("idle");
      setShown(suppliers);
    },
    submit: () => {
      setStatus("thinking");
      timer.current = setTimeout(() => {
        if (/error/i.test(text)) {
          setError(new Error("The gateway timed out. Try again."));
          setStatus("error");
          return;
        }
        const [, rest = ""] = text.split(/except/i);
        setShown(suppliers.filter((name) => !rest.toLowerCase().includes(name.slice(0, 3).toLowerCase())));
        setStatus("ready");
      }, 800);
    },
  };

  return (
    <div data-slot="example-filter-search" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "28rem" }}>
      <FilterSearch choices={choices} label="Filter suppliers" placeholder="Try: suppliers except vak" />
      <output data-slot="example-filter-search-shown" style={{ fontSize: "0.875rem" }}>{shown.join(", ")}</output>
    </div>
  );
}
