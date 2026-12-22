"use client";

import { useState } from "react";
import { InlineEdit } from "../../inline-edit/react/index.ts";

async function save(value: string) {
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (value.toLowerCase().includes("fail")) throw new Error("The server refused this title");
}

export function InlineEditExample() {
  const [title, setTitle] = useState("Launch plan");
  const [summary, setSummary] = useState("Click any text to edit it. Enter saves, Escape puts the old text back.");
  return (
    <div data-slot="example-inline-edit" style={{ display: "grid", gap: "0.75rem", maxWidth: "32rem" }}>
      <InlineEdit value={title} onValueChange={setTitle} save={save} required label="Title" style={{ fontSize: "1.5rem", fontWeight: 600 }} validate={(value) => value.length > 60 && "Keep the title under 60 characters"} />
      <InlineEdit value={summary} onValueChange={setSummary} multiline autosave label="Summary" placeholder="Add a summary" style={{ color: "var(--vh-muted)" }} />
      <InlineEdit value="Owned by the parent" label="Owner" onValueChange={() => {}} />
    </div>
  );
}
